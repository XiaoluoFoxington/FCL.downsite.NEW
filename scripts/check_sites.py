#!/usr/bin/env python3
"""并行探测 data/software/*/detail.json 里的官方网站与 GitHub 链接。

跨平台（Windows / Linux / macOS），仅用标准库：
    python scripts/check_sites.py            # 探测全部链接
    python scripts/check_sites.py --ping     # 改用 ICMP ping（需要管理员/root 权限）
"""
import argparse
import asyncio
import json
import platform
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
TIMEOUT = 10


def collect_urls() -> list[dict]:
    urls, seen = [], set()
    for d in sorted((ROOT / "data" / "software").glob("*/detail.json")):
        data = json.loads(d.read_text(encoding="utf-8"))
        name = json.loads((ROOT / "data" / "software.json").read_text(encoding="utf-8"))
        soft = next(s for s in name if s["id"] == int(d.parent.name))
        for entry in data.get("info", []):
            href = entry.get("href")
            if href and href.startswith("http") and href not in seen:
                seen.add(href)
                urls.append({"id": soft["id"], "name": soft["name"], "key": entry.get("name", "?"), "url": href})
    return urls


async def check_http(url: str) -> tuple[bool, str]:
    import urllib.request
    loop = asyncio.get_running_loop()

    def do():
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "Mozilla/5.0 site-check"})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                return True, f"HTTP {r.status}"
        except Exception as e:
            # 405 等说明服务器活着，只是不接受 HEAD，改 GET 再试一次
            if hasattr(e, "code") and e.code in (403, 405, 501):
                try:
                    req2 = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 site-check"})
                    with urllib.request.urlopen(req2, timeout=TIMEOUT) as r:
                        return True, f"HTTP {r.status} (GET)"
                except Exception as e2:
                    if hasattr(e2, "code"):
                        return True, f"HTTP {e2.code} (GET)"
                    return False, str(e2)
            if hasattr(e, "code"):
                return False, f"HTTP {e.code}"
            return False, str(e)

    return await loop.run_in_executor(None, do)


async def check_ping(host: str) -> tuple[bool, str]:
    proc = await asyncio.create_subprocess_exec(
        *(["ping", "-n", "1", "-w", "5000", host] if platform.system() == "Windows"
          else ["ping", "-c", "1", "-W", "5", host]),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    out, _ = await asyncio.wait_for(proc.communicate(), TIMEOUT)
    text = out.decode(errors="ignore")
    ok = proc.returncode == 0 or ("time=" in text or "time<" in text or "时间=" in text)
    m = re.search(r"time[=<]([\d.]+)\s*ms|时间[=<]([\d.]+)ms", text)
    return ok, (f"{m.group(1) or m.group(2)} ms" if m and ok else ("ok" if ok else "unreachable"))


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ping", action="store_true", help="用 ICMP ping 代替 HTTP 请求")
    args = ap.parse_args()

    urls = collect_urls()
    print(f"共 {len(urls)} 个链接，{'ping' if args.ping else 'HTTP'} 并行探测中...\n")

    async def run(u):
        try:
            if args.ping:
                ok, msg = await check_ping(urlparse(u["url"]).netloc)
            else:
                ok, msg = await check_http(u["url"])
        except Exception as e:
            ok, msg = False, f"error: {e}"
        return u, ok, msg

    results = await asyncio.gather(*(run(u) for u in urls))
    results.sort(key=lambda r: (not r[1], r[0]["id"]))

    w = max(len(r[0]["name"]) for r in results) + 2
    for u, ok, msg in results:
        mark = "OK  " if ok else "FAIL"
        print(f"[{mark}] #{u['id']:<3} {u['name']:<{w}} {u['key']:<8} {msg:<24} {u['url']}")

    fails = [r for r in results if not r[1]]
    print(f"\n通过 {len(results) - len(fails)}/{len(results)}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
