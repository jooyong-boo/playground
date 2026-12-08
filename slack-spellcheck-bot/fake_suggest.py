"""테스트용 가짜 `spell-core suggest`: 줄마다 "틀린말→고친말\t..." 또는 빈 줄. 받은 줄은 argv[1] 파일에 남긴다.
argv[2]: ok | die(첫 줄에서 끝남) | hang(답하지 않음)"""
import sys
import time

FIXES = {"됬다": "됐다", "안되요": "안 돼요", "몇일": "며칠", "해보세요": "해 보세요", "할수있다": "할 수 있다"}
seen, mode = sys.argv[1], sys.argv[2]
for line in sys.stdin:
    with open(seen, "a", encoding="utf-8") as f:
        f.write(line)
    if mode == "die":
        sys.exit(1)
    if mode == "hang":
        time.sleep(60)
    pairs = [f"{w}→{r}" for w, r in FIXES.items() if w in line]
    if "지울말" in line:
        pairs.append("지울말→")  # 엔진이 가끔 내는 '지우라는' 지적
    print("\t".join(pairs), flush=True)
