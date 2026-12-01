const candidates = ['milk-cow', 'milkfolk', 'milk1989', 'milk_folk', 'milk-folk', 'ZhuanZ'];
for (const owner of candidates) {
  const url = `https://api.atomgit.com/api/v5/repos/${owner}/milk_folk`;
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    let body = '';
    try { body = JSON.stringify(await res.json()).slice(0, 200); } catch (e) { body = ''; }
    console.log(owner, res.status, body);
  } catch (e) {
    console.log(owner, 'ERR', e.message);
  }
}