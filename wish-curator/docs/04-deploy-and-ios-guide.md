# 추천장인 (Wish Curator) — Cloudflare 배포 & 아이폰 연동 가이드

## 1. Cloudflare D1 + Pages 배포 (무료 티어)

```bash
cd wish-curator/web
npm install

# 1) D1 데이터베이스 생성 후 출력된 database_id를 wrangler.toml에 기입
npx wrangler d1 create wish-curator-db

# 2) 스키마 마이그레이션 적용
npm run cf:migrate:remote

# 3) 프로덕션 빌드 및 Pages 배포
npm run build
npx wrangler pages deploy dist --project-name wish-curator
```

### Cloudflare Pages 환경 변수 (Settings → Environment variables)
| 변수명 | 설명 |
|---|---|
| `API_TOKEN` | 개인용 Bearer 비밀 토큰 (임의의 긴 문자열, iOS 단축어·GitHub Actions와 동일 값) |
| `VAPID_PUBLIC_KEY` | PWA Web Push용 VAPID 공개키 (`npx web-push generate-vapid-keys`) |
| `GITHUB_TOKEN` | GitHub PAT (`repo` 권한 — 신규 품목 등록 시 Actions 즉시 실행용) |
| `GITHUB_REPO` | 예: `jooyong-boo/playground` |

---

## 2. GitHub Actions Secrets 설정

레포지토리 `Settings → Secrets and variables → Actions`에 아래 3개를 등록합니다.
- `GEMINI_API_KEY`: Gemini API 키
- `CURATOR_API_URL`: 배포된 Cloudflare Pages URL (예: `https://wish-curator.pages.dev`)
- `CURATOR_API_TOKEN`: Cloudflare `API_TOKEN`과 동일한 토큰

---

## 3. 아이폰 Apple 미리알림 + 단축어 자동화

1. 아이폰 `미리알림` 앱에서 **`사고싶은것`** 리스트 생성 → 홈 화면에 `미리알림` 위젯 배치
2. `단축어` 앱 → **자동화** → `특정 시간(매일 22:00)` 또는 `충전기 연결 시` → **즉시 실행** 선택
3. 단축어 액션 구성:
   - `미리알림 찾기`: 목록 = `사고싶은것`, `완료되지 않음`
   - 각 항목을 `{ "external_id": "<제목>", "raw_text": "<제목>" }` JSON 배열로 구성
   - `URL 내용 가져오기`:
     - URL: `https://<your-pages-domain>/api/sync`
     - 메서드: `POST`
     - 헤더: `Authorization: Bearer <API_TOKEN>`, `Content-Type: application/json`
     - 본문: `{ "items": [...] }`

---

## 4. 아이폰 PWA 설치 & 잠금화면 푸시 켜기

1. 아이폰 Safari로 `https://<your-pages-domain>` 접속
2. 하단 **공유 버튼 → 홈 화면에 추가**
3. 홈 화면의 **추천장인** 아이콘으로 실행 → 우측 상단 **`연동 · 알림`** → **`푸시 알림 켜기`** 탭
