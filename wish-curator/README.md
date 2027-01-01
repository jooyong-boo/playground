# 추천장인 (Wish Curator)

아이폰 홈 화면 위젯(`Apple 미리알림`)에 `가습기`, `공기청정기`, `제습기` 같은 큰 카테고리를 적어두면, 세부 유형·상황별 선택 가이드·유형별 대표 인기 모델 비교·커뮤니티/유튜브 VS 대결 구도를 주기적으로 분석해 잠금화면 푸시와 모바일 웹 리포트로 제공하는 개인 구매 리서치 에이전트입니다.

## 문서

- [01-product-spec.md](docs/01-product-spec.md) — 서비스 기획서
- [02-architecture-and-data.md](docs/02-architecture-and-data.md) — Cloudflare Pages/Workers/D1 + GitHub Actions + iOS 단축어 아키텍처
- [03-research-pipeline.md](docs/03-research-pipeline.md) — 카테고리 마스터 분석 파이프라인 (v2)
- [04-deploy-and-ios-guide.md](docs/04-deploy-and-ios-guide.md) — Cloudflare 배포 · VAPID 푸시 · iOS 단축어 연동 가이드

## 구성

- `web/`: Cloudflare Pages + D1 + 모바일 퍼스트 PWA (에디토리얼 리서치 매거진 + 다크모드 자동 대응)
- `worker/`: GitHub Actions 연동 카테고리 마스터 리서치 워커 (`.github/workflows/wish-curator.yml`)
- `prototype/`: 로컬 단독 실행용 리서치 엔진 (`uv run python research.py "가습기"`)

## 로컬 실행

```bash
# 웹 프리뷰 (가습기 카테고리 마스터 샘플 데이터 내장)
cd web && npm install && npm run dev

# 테스트 및 프로덕션 빌드
cd web && npm test && npm run build
cd worker && uv run --with pytest pytest -q
```
