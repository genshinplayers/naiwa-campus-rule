#!/usr/bin/env python3
"""奶蛙 RAG sidecar：把文本编成向量，以及给候选条款做精排。

边界划得很死：
  · 规则数据、BM25、RRF 融合全部在 Node 侧，Python 不碰业务；
  · 这里挂了，Node 自动降级——没向量就纯 BM25，没精排就用融合顺序，答案不会中断；
  · 因此不需要事务、不需要状态、不需要持久化，重启即恢复。

监听 127.0.0.1，只给本机 Node 用。

两个模型常驻约 900M：编码模型（bge-small-zh，300M）+ 精排模型（bge-reranker-v2-m3-int8，600M）。
精排是懒加载的——没人问带长候选集的问题时，只有编码模型占内存。
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

MODEL_NAME = os.environ.get("NAIWA_RAG_MODEL", "BAAI/bge-small-zh-v1.5")
RERANK_NAME = os.environ.get("NAIWA_RERANK_MODEL", "BAAI/bge-reranker-v2-m3-int8")
MODEL_DIR = os.environ.get("NAIWA_RAG_MODELS", "/opt/naiwa-campus-rule/rag/models")
PORT = int(os.environ.get("NAIWA_RAG_PORT", "9188"))
MAX_BATCH = 64
MAX_RERANK_DOCS = 40

_model = None
_reranker = None


def get_model():
    """延迟加载但预热一次：首次调用含模型加载，约 2–3 秒；之后单条 8ms。"""
    global _model
    if _model is None:
        from fastembed import TextEmbedding
        _model = TextEmbedding(model_name=MODEL_NAME, cache_dir=MODEL_DIR, threads=1)
    return _model


def get_reranker():
    """精排模型，启动时后台预热（见 __main__），之后 12 条候选约 60–120ms。

    为什么必须预热而不能再懒加载：Node 侧精排走 5 秒同步超时，
    懒加载的第一次调用注定超时，而超时会被计进熔断——接下来一分钟里
    所有精排都被跳过，表现成「精排时好时坏」，很难查出是加载慢导致的。
    预热放在后台线程，不阻塞 /embed 先可用。
    """
    global _reranker
    if _reranker is None:
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        _reranker = TextCrossEncoder(model_name=RERANK_NAME, cache_dir=MODEL_DIR, threads=2)
    return _reranker


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1024 * 1024:
            self._send(413, {"error": "body too large"})
            return None
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {
                "ok": True,
                "model": MODEL_NAME,
                "ready": _model is not None,
                "rerank_model": RERANK_NAME,
                "rerank_ready": _reranker is not None,
            })
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path == "/embed":
            return self._embed()
        if self.path == "/rerank":
            return self._rerank()
        if self.path == "/parse-pdf":
            return self._parse_pdf()
        return self._send(404, {"error": "not found"})

    def _embed(self):
        try:
            payload = self._read_json()
            if payload is None:
                return
            texts = payload.get("texts") or []
            if not isinstance(texts, list) or not texts:
                return self._send(400, {"error": "texts must be a non-empty array"})
            if len(texts) > MAX_BATCH:
                return self._send(400, {"error": "too many texts, max %d" % MAX_BATCH})

            out = []
            for vec in get_model().embed([str(t)[:2000] for t in texts]):
                v = vec.tolist()
                # 归一化：Node 侧直接点积即余弦，省一次开方
                norm = sum(x * x for x in v) ** 0.5 or 1.0
                out.append([round(x / norm, 6) for x in v])
            self._send(200, {"vectors": out, "dim": len(out[0])})
        except Exception as exc:  # 任何异常都返回 500，Node 侧据此降级
            self._send(500, {"error": str(exc)[:200]})

    def _rerank(self):
        """输入 query + documents，输出与 documents 同序的相关性分数。

        不返回排序结果，只返回分数：排序留在 Node 侧做，因为最终排序要兼顾
        RRF 名次（多路都命中的条款不该被一次精排直接踢出局），Python 不该知道这个规则。
        """
        try:
            payload = self._read_json()
            if payload is None:
                return
            query = str(payload.get("query") or "").strip()
            docs = payload.get("documents") or []
            if not query:
                return self._send(400, {"error": "query required"})
            if not isinstance(docs, list) or not docs:
                return self._send(400, {"error": "documents must be a non-empty array"})
            if len(docs) > MAX_RERANK_DOCS:
                return self._send(400, {"error": "too many documents, max %d" % MAX_RERANK_DOCS})
            # 条款正文很长，精排模型截断到 1200 字符足够判断相关性
            scores = [float(s) for s in get_reranker().rerank(query, [str(d)[:1200] for d in docs])]
            self._send(200, {"scores": [round(s, 6) for s in scores]})
        except Exception as exc:
            self._send(500, {"error": str(exc)[:200]})

    def _parse_pdf(self):
        """文字版 PDF → 一段纯文本，交给 Node 侧原有切分逻辑。

        为什么传路径而不是 base64：
          · 20MB 的 PDF 转 base64 是 27MB JSON，_read_json 的 1MB 上限要放开，
            而且编码/解码各一次，内存峰值翻三倍；
          · sidecar 与 Node 同机同用户，Node 先把上传缓冲落盘再给路径，
            比把整份二进制塞进 HTTP body 干净。
        安全边界：只读、只认 .pdf、只接受本机调用（监听 127.0.0.1）。
        """
        try:
            payload = self._read_json()
            if payload is None:
                return
            path = str(payload.get("path") or "").strip()
            if not path:
                return self._send(400, {"error": "path required"})
            if not path.lower().endswith(".pdf"):
                return self._send(400, {"error": "only .pdf accepted"})
            if not os.path.isfile(path):
                return self._send(400, {"error": "file not found"})
            if os.path.getsize(path) > 30 * 1024 * 1024:
                return self._send(413, {"error": "pdf larger than 30MB"})

            from pdf_extract import parse_pdf
            result = parse_pdf(path, max_pages=int(payload.get("max_pages") or 200))
            stats = result.get("stats") or {}
            # 只看 text 非空会误判：全是扫描页时正文只有占位标记，必须按有效字数判断
            if not stats.get("valid_chars"):
                return self._send(422, {
                    "error": "没有可提取的文字（扫描件需先转成文字或 Word）",
                    "stats": stats,
                })
            self._send(200, result)
        except Exception as exc:  # 解析失败一律 500，Node 侧转成可读提示
            self._send(500, {"error": str(exc)[:300]})

    def log_message(self, *args):
        pass  # 不写访问日志，避免 systemd journal 被刷满


if __name__ == "__main__":
    import threading
    # PDF 解析不需要向量模型，本机没有 models 目录时用 NAIWA_SIDECAR_NOMODEL=1
    # 只起解析路由，便于开发期单测 /parse-pdf
    if os.environ.get("NAIWA_SIDECAR_NOMODEL") != "1":
        get_model()  # 启动即加载，避免第一个请求撞上冷启动
        # 精排模型在后台预热：编码服务不必等它加载完就能接请求
        threading.Thread(target=get_reranker, daemon=True).start()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("naiwa rag sidecar on 127.0.0.1:%d model=%s rerank=%s" % (PORT, MODEL_NAME, RERANK_NAME), flush=True)
    srv.serve_forever()
