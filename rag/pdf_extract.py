#!/usr/bin/env python3
"""PDF 文字提取：表格感知的逐页抽取。

目标只有一个——把 PDF 变成「和 docx 一样的一段纯文字」，交给 Node 侧原有的
splitClauses() 切条款，切分逻辑一行不改。

借鉴 enterprise_document_rag 的三处做法，都是学校通知 PDF 的真实痛点：

  1. 表格单独抽（pdf_native.py 的 TABLE_SETTINGS + bbox 避让）
     名额 / 金额表若走 page.extract_text()，会被拉成
     "学院 名额 金额 学院 名额 金额" 这样的连续串，
     切条款后无法判断哪个名额属于哪个学院 —— 这是会导致判定出错的实伤。
  2. dedupe_chars(tolerance=1)
     部分 PDF 把同一字符绘制两遍，直接抽得到 "国国 家家 奖奖"。
  3. 页码行丢弃
     「第 3 页 共 5 页」混进条款正文，检索时会被当成条款内容。

刻意不做的事：
  · 扫描页 OCR。没有 OCR 就输出占位标记，让用户知道少了哪页，
    而不是静默给出半份内容 —— 规则库缺条款比报错危险得多。
  · 双栏重排。按 (top, x0) 排序只能让同高度的左右块相邻，解决不了跨栏串行；
    学校通知基本单栏，为一个低频形态引入版面推断，误判代价大于收益。

行内空格规则相对 pdf_native.py 改了一处：中文相邻词之间不插空格。
原实现用 gap > max(1.5, size*0.20) 判断，英文字间正确，但中文 PDF 常有
3~4pt 的字间距，照抄会切出 "奖 学 金"，检索直接失配。
"""
import re

MIN_TEXT_CHARS = 20
LARGE_IMAGE_COVERAGE = 0.60
MIXED_IMAGE_COVERAGE = 0.15
LINE_Y_TOLERANCE = 3.0

# lines 策略只认有边框的表格；snap/join/intersection 三个容差吸收扫描件里
# 边框轻微歪斜、单元格线断开的常见退化。数值与 pdf_native.py 一致。
TABLE_SETTINGS = {
    "vertical_strategy": "lines",
    "horizontal_strategy": "lines",
    "snap_tolerance": 3,
    "join_tolerance": 3,
    "intersection_tolerance": 3,
}

# 整行匹配才算页码。「第 3 页 共 5 页」「- 3 -」「3 / 5」「Page 3 of 5」覆盖了
# 学校公文最常见的四种页脚写法；不按位置（页面底部 8%）判断，是因为首页页脚
# 常放发文日期，按位置切会误伤。
FOLIO_RE = re.compile(
    r"^\s*(?:"
    r"第\s*\d+\s*页(?:\s*[，,/]?\s*共\s*\d+\s*页)?"
    r"|共\s*\d+\s*页(?:\s*[，,/]?\s*第\s*\d+\s*页)?"
    r"|[-—–]\s*\d+\s*[-—–]"
    r"|\d+\s*/\s*\d+"
    r"|[Pp]age\s+\d+\s+of\s+\d+"
    r")\s*$"
)

_CJK_RE = re.compile(r"[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]")
# 「附表 1」「附件2」这类独立成行的附录标题。
# 为什么要标出来：附录（申请表、成绩单模板）跟在最后一条条款后面时，会被整块
# 并进那一条的正文——实测一份 13 页的学分认定办法，第十三条因为挂了 5 份附表，
# 正文从 60 字涨到 1787 字，BM25 的长度归一化直接把它压到检索末位，
# 「本办法何时实施」反而搜不到它自己。加边界标记不改变切分结果，
# 但模型能看出「这里开始是表格」，不会再把它当成条款续写。
_APPENDIX_RE = re.compile(r"^(附表|附件)\s*([0-9]{1,2})\s*(.{0,30})$", re.M)
# 中文与中文之间的空格。pdfplumber 的 table.extract() 按字符 x 坐标插空格，
# 中文表单会被拆成「姓 名」「分 管 教 学 领 导」——加空格后 BM25 子串匹配全断。
# 只删「两边都是中文」的空格：数字与中文之间（「16 学时」）、英文短语（「Course Name」）不动。
_CJK_SPACE_RE = re.compile(
    r"(?<=[\u4e00-\u9fff\uff00-\uffef])[ \t]+(?=[\u4e00-\u9fff\uff00-\uffef])"
)


def _squeeze_cjk(text):
    return _CJK_SPACE_RE.sub("", text)


def _mark_appendix(text):
    """给「附表 1」「附件2」这类标题加书名号边界，返回（新文本，附录数）。

    只标注不删除：名额分配表常常就挂在附件里，删了会让判定失去依据；
    加标记的作用是让 LLM 看出「这里开始是表格」，不再当成条款续写。
    """
    count = 0

    def repl(m):
        nonlocal count
        count += 1
        kind, num, title = m.group(1), m.group(2), m.group(3).strip()
        label = (kind + num).strip()
        return "【%s%s】" % (label, (" · " + title) if title else "")

    return _APPENDIX_RE.sub(repl, text), count


def _is_cjk(ch):
    return bool(ch) and bool(_CJK_RE.match(ch))


def _image_coverage(page):
    """图片总面积 / 页面积。用于区分「数字页」「扫描页」「混合页」。"""
    try:
        page_area = float(page.width) * float(page.height)
    except Exception:
        return 0.0
    if page_area <= 0:
        return 0.0
    area = 0.0
    for img in getattr(page, "images", []) or []:
        w = max(0.0, float(img.get("x1", 0)) - float(img.get("x0", 0)))
        h = max(0.0, float(img.get("bottom", 0)) - float(img.get("top", 0)))
        area += w * h
    return min(area / page_area, 1.0)


def _inside_table(word, bboxes):
    cx = (float(word["x0"]) + float(word["x1"])) / 2
    cy = (float(word["top"]) + float(word["bottom"])) / 2
    for x0, top, x1, bottom in bboxes:
        if x0 <= cx <= x1 and top <= cy <= bottom:
            return True
    return False


def _group_lines(words):
    """按纵向位置聚行。同一行内再按 x 排序，避免 PDF 内部顺序与视觉顺序不一致。"""
    ordered = sorted(words, key=lambda w: (float(w["top"]), float(w["x0"])))
    lines, current, current_top = [], [], None
    for word in ordered:
        top = float(word["top"])
        if current_top is None:
            current, current_top = [word], top
            continue
        if abs(top - current_top) <= LINE_Y_TOLERANCE:
            current.append(word)
        else:
            lines.append(sorted(current, key=lambda w: float(w["x0"])))
            current, current_top = [word], top
    if current:
        lines.append(sorted(current, key=lambda w: float(w["x0"])))
    return lines


def _line_text(words):
    """把一行里的词拼起来。

    gap 判据来自 pdf_native.py；追加的中文判断是必须的：中文词之间天然有
    字间距，只按 gap 判断会在本该连续的字中间插空格（"奖 学 金"），
    而奶蛙的条款正则和 BM25 都以连续中文匹配，插了空格等于失配。
    """
    if not words:
        return ""
    result = str(words[0]["text"])
    prev = words[0]
    for cur in words[1:]:
        gap = float(cur["x0"]) - float(prev["x1"])
        size = float(cur.get("size") or 10)
        if gap > max(1.5, size * 0.20):
            tail, head = result[-1:], str(cur["text"])[:1]
            if not (_is_cjk(tail) and _is_cjk(head)):
                result += " "
        result += str(cur["text"])
        prev = cur
    return result.strip()


def _table_text(table):
    """表格转「行内用 | 分隔」的文本。

    丢掉空单元格是必要的：学校通知的附表多是空表单（待手写），
    一行抽出来是「姓 名 |  | 性别 |  |  | 学号 |」，空格比内容多十倍，
    既稀释 BM25 又让条款看起来像乱码；压成「姓名 | 性别 | 学号」后可读得多。
    代价是多行表格的列不再严格对齐，但下游只做文本检索、不重建表结构，可以接受。
    """
    rows = table.extract() or []
    lines = []
    for row in rows:
        cells = []
        for cell in row:
            text = _squeeze_cjk(cell.strip()) if isinstance(cell, str) else ""
            if text:
                cells.append(text)
        if cells:
            lines.append(" | ".join(cells))
    return "\n".join(lines)


def parse_page(page):
    """单页解析，返回 {type, text, chars, tables}。

    分类与抽取共用同一次 extract_words，避免 classify 用 extract_text、
    extract 用 extract_words 各解析一遍（B 的实现里每个页面要跑两遍解析，
    一份 20 页通知在 4 核机上多花约 2 秒）。
    """
    try:
        page = page.dedupe_chars(tolerance=1)
    except Exception:
        pass

    images = getattr(page, "images", []) or []
    coverage = _image_coverage(page)

    # 只有页面里存在线条/矩形才可能是有边框表格；否则跳过 find_tables。
    # find_tables 在纯文字页上要跑 100~300ms，纯文字通知通常十几页，
    # 省掉这一判断会额外花掉 2~4 秒。
    tables = []
    try:
        if getattr(page, "lines", None) or getattr(page, "rects", None):
            tables = page.find_tables(TABLE_SETTINGS)
    except Exception:
        tables = []

    try:
        words = page.extract_words(
            keep_blank_chars=False, use_text_flow=False, extra_attrs=["size"]
        )
    except Exception:
        words = []

    char_count = len("".join(str(w.get("text", "")) for w in words))
    has_table = bool(tables)

    if char_count == 0 and not has_table:
        page_type = "scanned" if images else "empty"
    elif char_count < MIN_TEXT_CHARS and not has_table:
        page_type = "scanned" if images else "empty"
    elif char_count < MIN_TEXT_CHARS and images and coverage >= LARGE_IMAGE_COVERAGE:
        page_type = "scanned"
    elif char_count >= MIN_TEXT_CHARS and images and coverage >= MIXED_IMAGE_COVERAGE:
        page_type = "mixed"
    else:
        page_type = "digital"

    if page_type in ("scanned", "empty"):
        return {"type": page_type, "text": "", "chars": char_count, "tables": 0}

    bboxes = [tuple(float(v) for v in t.bbox) for t in tables]
    blocks = []
    for line in _group_lines([w for w in words if not _inside_table(w, bboxes)]):
        text = _line_text(line)
        if not text or FOLIO_RE.match(text):
            continue
        blocks.append((min(float(w["top"]) for w in line), min(float(w["x0"]) for w in line), text))

    for table in tables:
        text = _table_text(table)
        if text:
            x0, top = float(table.bbox[0]), float(table.bbox[1])
            blocks.append((top, x0, text))

    # 交错还原阅读顺序：只按 y 排会让表格整体跑到页末，条款与名额表脱节
    blocks.sort(key=lambda b: (b[0], b[1]))
    return {
        "type": page_type,
        "text": "\n".join(b[2] for b in blocks).strip(),
        "chars": char_count,
        "tables": len(tables),
    }


def parse_pdf(path, max_pages=200):
    """解析整份 PDF。返回 {text, pages, stats}。

    max_pages 兜底：见过一份 300 页的附件汇编，不设上限会把 Node 侧 60 秒超时撑爆。
    """
    import pdfplumber

    pages = []
    chunks = []
    scanned = []
    table_total = 0
    valid_chars = 0

    with pdfplumber.open(path) as pdf:
        total = len(pdf.pages)
        for index, page in enumerate(pdf.pages[:max_pages], start=1):
            info = parse_page(page)
            table_total += info["tables"]
            pages.append({
                "page": index,
                "type": info["type"],
                "chars": info["chars"],
                "tables": info["tables"],
            })
            if info["type"] == "scanned":
                scanned.append(index)
                # 占位写进正文，用户导入后能看见「第 4 页没抽到字」，
                # 而不是发现问题时才回头怀疑解析
                chunks.append("【第 %d 页是扫描图片，未提取到文字】" % index)
            elif info["text"]:
                chunks.append(info["text"])
                valid_chars += len(info["text"])

    text = "\n\n".join(chunks)
    # 表格以外的正文也可能带中文字间距（部分排版软件逐字定位），统一收一遍
    text = _squeeze_cjk(text)
    text, appendix_count = _mark_appendix(text)
    # 行尾空白与多余空行会干扰 splitClauses 的「第X条」定位
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()

    return {
        "ok": True,
        "text": text,
        "pages": pages,
        "stats": {
            "total_pages": total,
            "parsed_pages": min(total, max_pages),
            "truncated": total > max_pages,
            "text_chars": len(text),
            # 去掉扫描页占位标记后的真实字数：整份都是扫描件时 text_chars 仍有
            # 几十个占位字，上游若只看 text 非空会误判成「解析成功」
            "valid_chars": valid_chars,
            "table_count": table_total,
            "appendix_count": appendix_count,
            "scanned_pages": scanned,
        },
    }
