# Justism 포토부스

학교 축제에서 운영자 iPad 한 대로 네 컷을 촬영하고 학생이 공용 링크에서 자신의 사진을 받는 웹사이트입니다. React, TypeScript, Vite 정적 앱과 Supabase 서버 기능으로 구성했습니다.

## 현재 배포

| 화면 | HTTPS 주소 |
| --- | --- |
| 학생 사진 조회 | [https://kilexep.github.io/justism-photobooth/lookup/](https://kilexep.github.io/justism-photobooth/lookup/) |
| 운영자 촬영 | [https://kilexep.github.io/justism-photobooth/booth/](https://kilexep.github.io/justism-photobooth/booth/) |
| 관리자 사진 목록 | [https://kilexep.github.io/justism-photobooth/admin/](https://kilexep.github.io/justism-photobooth/admin/) |

세 화면은 각각 독립된 HTML 주소로 바로 열립니다. 기존 학생용 공용 루트 주소는 학생 사진 조회로 연결되고, 기존 `#/booth`와 `#/admin` 링크는 각 새 주소로 이동합니다.

Justism 전용 Supabase 무료 프로젝트(서울 리전)에 저장 API, 비공개 사진 버킷과 조회 테이블을 연결했습니다. 촬영 링크를 열면 바로 프레임을 선택할 수 있습니다. 시험 조회 기한은 2026년 12월 26일 오후 8시 58분(한국 시간)으로 설정했습니다. 행사 운영에 맞춘 실제 조회 종료 시각은 운영자가 확정해야 합니다.

## 로컬에서 사용하기

Node.js 22.18 이상을 설치한 Windows PowerShell에서 프로젝트 루트를 열고 실행합니다.

```powershell
npm.cmd ci
npm.cmd run dev
```

| 화면 | 주소 |
| --- | --- |
| 학생 사진 조회 | [http://127.0.0.1:5173/lookup/](http://127.0.0.1:5173/lookup/) |
| 운영자 촬영 | [http://127.0.0.1:5173/booth/](http://127.0.0.1:5173/booth/) |
| 관리자 사진 목록 | [http://127.0.0.1:5173/admin/](http://127.0.0.1:5173/admin/) |

Supabase 연결 정보 없이 실행하면 로컬 테스트 모드가 열립니다. 첫 프레임을 고르면 카메라 연결이 자동으로 시작됩니다. 카메라를 사용할 수 없는 경우 `테스트 영상 사용`을 선택할 수 있습니다. 연결된 카메라나 테스트 영상은 부스 화면을 계속 사용하는 동안 재사용합니다. 촬영 준비 화면에는 장식 없는 실시간 미리보기가 표시되고 `촬영 시작`을 누르면 첫 번째 컷의 프레임이 나타납니다. 각 컷은 10초 뒤 자동 촬영되며, 촬영 중에는 `즉시 촬영`으로 현재 컷을 바로 찍을 수 있습니다. 남은 시간이 5초가 되면 화면 중앙에 숫자가 표시되고 5·4·3·2·1초에 카운트다운 효과음이 재생됩니다. 촬영 순간에는 셔터음이 재생됩니다. 네 컷 합성이 완료되면 에어혼과 양쪽 색종이 효과가 한 번 재생됩니다. 네 컷 미리보기는 촬영 버튼 아래에 가로로 표시됩니다. 가상 학번 `00123`을 등록하고 다른 브라우저나 시크릿 창에서 같은 학번으로 사진을 조회하고 JPEG를 저장할 수 있습니다.

테스트 데이터는 Vite 서버 프로세스의 메모리에 보관됩니다. 서버를 재시작하면 삭제됩니다. 로컬 테스트 모드는 루프백 주소에서 이용하며 테스트 화면에는 가상 정보 사용 안내가 표시됩니다.

관리자 페이지의 로컬 데모 비밀번호는 기본값 `2468`이며, Git에서 제외되는 `.env.local`의 `JUSTISM_MOCK_ADMIN_PASSWORD`로 변경할 수 있습니다. 관리자 로그인 후 저장된 사진과 등록 학번을 확인하고 전체 또는 두 프레임별로 구분해 볼 수 있습니다. 각 목록의 사진 수가 표시되며 사진을 누르면 큰 미리보기가 열립니다.

실서비스에서는 촬영 링크에서 첫 프레임을 선택하면 카메라 연결을 시작합니다. 최초에는 브라우저의 카메라 권한을 허용해야 합니다. 사진 합성, 학번 등록, 저장, 재촬영, 다음 팀과 프레임 변경 사이에도 같은 카메라 연결을 유지합니다. 관리자 페이지로 이동하거나 부스 페이지를 닫으면 카메라를 종료합니다. 학생 조회는 별도의 `/lookup/` 주소에서 진행합니다. 카메라 연결이 실제로 중단된 경우 다시 연결할 수 있습니다. 사진 한 장에는 대표 학생 한 명의 학번을 등록합니다. 학생 조회 화면에는 학번 입력란 하나가 있으며, 해당 학번으로 등록된 촬영 결과를 모두 보여 줍니다.

Safari 탭을 닫고 다시 열 때의 카메라 권한은 Safari 웹사이트 설정에서 관리합니다. 부스 주소에서 페이지 메뉴의 웹사이트 설정을 열고 카메라를 `허용`으로 선택할 수 있습니다. [Apple iPad Safari 설정 안내](https://support.apple.com/ko-kr/guide/ipad/ipad8ea0fc1a/ipados).

iPad Safari에서 촬영 링크를 열고 공유 메뉴의 `홈 화면에 추가`를 선택합니다. `웹 앱으로 열기`가 표시되면 켜고 추가합니다. 홈 화면에 생성된 저스트 포토부스의 검은색 J. 아이콘을 누르면 주소 표시줄이 없는 독립 웹앱에서 프레임 선택 화면으로 바로 이동합니다. [Apple 홈 화면 웹앱 안내](https://support.apple.com/ko-kr/guide/ipad/ipad8f1f7a29/ipados).

Safari 탭의 전체화면에서는 학번 숫자 키패드를 제공하고, 카메라 권한 요청이나 화면 회전으로 전체화면이 종료되면 이후 촬영 및 저장 버튼에서 복귀를 시도합니다.

## 프레임과 사진 합성

- 직접 제공한 `frame/Justism_standard.png`, `frame/Justism_startup_edition.png`를 기준으로 했습니다. 원본 해상도는 각각 6,192 × 18,456px입니다.
- 배포용 `public/frames/`에는 원본 알파와 보이는 RGB 픽셀을 보존한 WebP 데이터와 화면용 축소 미리보기가 있습니다. 원본 파일로부터 `npm.cmd run frames:prepare`로 다시 만들 수 있습니다. 프레임의 그림, 글자, 로고, QR은 원본 그대로 사용했습니다.
- 미리보기와 결과는 좌우 반전된 카메라 중앙 cover 크롭을 사용하며, 원본 프레임은 정방향으로 합성됩니다. 최종 JPEG는 원본 해상도를 유지합니다. 원본 크기가 iPad 캔버스 한도를 넘으므로 최대 3,096 × 512px 영역으로 합성하고 Worker에서 JPEG를 인코딩합니다.
- 기본 JPEG 품질은 93입니다. 파일이 서버 업로드 한도를 넘어서는 입력의 경우 원본 해상도를 유지하면서 JPEG 품질을 단계적으로 조정합니다. 조회 목록에는 작은 합성 미리보기(516 × 1,538px)를 사용합니다.
- 서버에는 최종 JPEG와 그 합성 미리보기만 전송합니다. 촬영 영상 네 장은 브라우저 메모리에서 합성 후 해제됩니다.

## 촬영 효과음

효과음은 모노 PCM WAV로 제공됩니다. 음원은 부스 화면을 열 때 미리 불러오고 프레임 선택 등 실제 버튼 탭으로 브라우저의 오디오 재생을 활성화합니다. iPad Safari에서 지원되는 경우 오디오 세션을 미디어 재생 모드로 설정합니다. Web Audio가 중단되거나 이전 iPadOS에서 미디어 재생 모드를 지정할 수 없는 경우에는 같은 오디오 요소를 재사용해 효과음을 재생합니다. [WebKit의 무음 모드 및 Web Audio 안내](https://bugs.webkit.org/show_bug.cgi?id=237322)

- `public/sounds/countdown.wav`는 Denelson83의 [1000Hz.ogg](https://commons.wikimedia.org/wiki/File:1000Hz.ogg)를 0.14초로 편집하고 음량을 높였습니다.
- `public/sounds/shutter.wav`는 Doitashimashite의 [Holga shuttersound.ogg](https://commons.wikimedia.org/wiki/File:Holga_shuttersound.ogg)에 녹음된 첫 번째 기계식 셔터음을 0.205초로 편집하고 작은 소리의 음량을 높였습니다.
- `public/sounds/airhorn.wav`는 [DJ Airhorn Sound Effect 001 — Troy Pippen](https://www.youtube.com/watch?v=UaUa_0qPPgc)의 영상 ID와 일치하는 [공개 사운드 클립](https://tuna.voicemod.net/sound/294c7b87-d33c-4eb4-826e-a6a04c223d81)을 앞뒤 무음을 정리하고 2.807초 WAV로 변환했습니다. 네 컷 합성 완료 시 재생합니다.
- `public/sounds/button.wav`는 [가재맨 - 엄 효과음 — 효과음 플레이리스트](https://www.youtube.com/watch?v=VFy8Co9r1po)의 설명에 제공된 [다운로드 파일](https://drive.google.com/file/d/1rm2CcfwkU6dv8QQANSLLeFhLXXVXCaIX/view)을 0.299초 WAV로 편집했습니다. 프레임 선택, 촬영 시작, 유효한 학번으로 사진 저장을 요청할 때 재생합니다.
- `public/sounds/silence.wav`는 촬영 시작 탭으로 오디오 재생을 활성화하기 위한 0.06초 무음 파일입니다.

## 빌드 및 테스트

```powershell
npm.cmd test
npm.cmd run build
npx.cmd --yes deno@2.9.9 check --node-modules-dir=none --no-lock supabase/functions/justism/index.ts
```

브라우저 자동 테스트는 실제 Pages와 같은 하위 경로에 빌드 결과를 제공하고, 로컬 모의 API를 사용합니다. Chromium과 WebKit을 설치한 뒤 실행합니다.

```powershell
npx.cmd playwright install chromium webkit
npm.cmd run test:e2e
```

Windows에 설치된 Chrome을 사용하려면 PowerShell에서 `$env:JUSTISM_BROWSER_CHANNEL='chrome'`를 설정합니다. 테스트 결과와 합성 샘플은 `test-results/`에 생성됩니다. 상세 검수 상태는 [TEST_REPORT.md](TEST_REPORT.md)를 참조하세요.

## GitHub Pages 실서비스 배포

### 1. Supabase 준비

Justism 운영에 사용할 Supabase 프로젝트를 지정합니다. 프로젝트 URL과 publishable key는 GitHub Pages 빌드에서 사용하고, 서버 비밀키는 Edge Function에만 설정합니다.

```powershell
npx.cmd --yes supabase@2.122.1 login
npx.cmd --yes supabase@2.122.1 link --project-ref <project-ref>
npx.cmd --yes supabase@2.122.1 db push --linked
```

위 마이그레이션은 학번 조회 HMAC과 관리자 화면용으로 암호화된 학번을 보관하는 사진 테이블, 업로드 중복 방지, 저장·조회 요청 제한, 관리자 세션과 비공개 버킷을 구성합니다. 학번·이름 조합을 사용하는 기존 조회 연결 테이블에서 이전할 때는 기존 사진의 처리 여부를 먼저 확정해야 하며, 전환 마이그레이션은 사진 레코드가 존재하면 실행을 중단합니다. 관리자 기능을 추가하는 마이그레이션은 기존 학번 전용 사진을 보존합니다.

`supabase/functions/.env.example`을 복사해 `supabase/functions/.env.local`에 다음 실제 값을 설정합니다. 이 파일은 Git에서 제외됩니다.

| 설정 | 값 |
| --- | --- |
| `JUSTISM_LOOKUP_SECRET` | 서로 다른 조회 키를 생성하는 32바이트 이상의 무작위 비밀값. 행사 사진이 모두 삭제될 때까지 동일한 값을 유지합니다. |
| `JUSTISM_ADMIN_PASSWORD_HASH` | `JUSTISM_LOOKUP_SECRET`를 키로 `admin/password/v1:`과 관리자 비밀번호를 이어 붙인 문자열에 계산한 HMAC-SHA256의 소문자 16진수 값. |
| `JUSTISM_CLEANUP_SECRET` | 삭제 작업을 승인하는 별도의 32바이트 이상의 무작위 비밀값 |
| `JUSTISM_EXPIRES_AT` | 운영자가 확정한 조회 종료 시각. 시간대를 포함한 ISO 8601 형식으로 입력합니다. |
| `JUSTISM_ALLOWED_ORIGIN` | 예시 `https://OWNER.github.io` (저장소 경로는 제외) |

행사 종료 후 7일을 조회 종료일 후보로 제안합니다. 실제 시각은 행사 운영자가 확정하고 설정해야 합니다. 학생 화면은 서버의 조회 기한을 한국 시간으로 표시합니다.

```powershell
npx.cmd --yes supabase@2.122.1 secrets set --env-file supabase/functions/.env.local
npx.cmd --yes supabase@2.122.1 functions deploy justism --use-api --no-verify-jwt
```

촬영 링크에 접속한 사람은 계정 없이 사진을 저장할 수 있습니다. 서버는 사진 유효성, 행사 조회 기한과 저장 요청 빈도를 검사합니다. 저장 요청은 1분에 네트워크별 15회, 전체 120회까지 허용됩니다. 사진 조회는 별도의 요청 제한을 사용합니다. 사진 테이블과 Storage 버킷의 접근은 서버 기능을 통해 처리됩니다.

등록 학번은 기존 조회용 HMAC과 별도로 AES-GCM으로 암호화해 저장합니다. 관리자는 서버에서 비밀번호를 확인한 뒤 30분 동안 사진 목록에 접근할 수 있으며, 로그아웃하면 세션이 해제됩니다. 관리자 비밀번호 확인은 네트워크별 시간당 5회, 전체 하루 12회의 실패 제한을 사용합니다. 관리자 기능을 추가하기 전에 저장된 사진 중 암호화된 학번이 없는 사진에는 학번 `확인 불가`가 표시됩니다.

Supabase Vault에 `justism_url`(프로젝트 API URL)과 `justism_cleanup_secret`(함수에 설정한 동일한 삭제 비밀값)을 등록한 후 SQL Editor에서 [supabase/schedule-cleanup.sql](supabase/schedule-cleanup.sql)을 실행해 10분마다 삭제 작업을 예약합니다. 사진 조회와 서명 URL은 만료 시 즉시 차단되며, 삭제 작업은 파일 두 개와 사진 레코드를 제거합니다. 업로드 진행 중일 가능성이 있는 레코드는 유예 시간 후 삭제하며, 실패한 삭제는 다음 작업에서 재시도됩니다.

관련 문서 [Edge Function 인증](https://supabase.com/docs/guides/functions/auth), [Storage 비공개 버킷](https://supabase.com/docs/guides/storage/buckets/fundamentals), [Edge Function 예약 작업](https://supabase.com/docs/guides/functions/schedule-functions).

### 2. GitHub Pages 준비

사용할 GitHub 저장소를 지정하고 프로젝트 소스와 `public/frames/`를 주 브랜치 `main`으로 업로드합니다. `.gitignore`는 원본 `frame/`, 인수인계 폴더, 환경 파일, 테스트 사진, 로컬 데이터와 빌드 출력물을 제외합니다.

GitHub 저장소의 Settings → Secrets and variables → Actions → Variables에 다음 공개 설정을 등록합니다.

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Settings → Pages에서 Source를 **GitHub Actions**로 선택합니다. [.github/workflows/pages.yml](.github/workflows/pages.yml)이 테스트, 빌드와 Pages 배포를 실행합니다. 배포 설정에 Supabase service role 키 또는 비밀키를 넣지 않습니다. Vite 빌드는 상대 경로를 사용합니다.

배포 URL 형식은 `https://OWNER.github.io/REPO/`입니다. 촬영 화면은 `/booth/`, 관리자 화면은 `/admin/`, 학생 사진 조회는 `/lookup/` 주소를 사용합니다. 운영자가 방과 후 학교 단톡방에 학생용 공통 주소를 공유합니다. 관련 문서 [GitHub Pages 워크플로](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

### 3. 행사 전 검수

실제 Supabase 프로젝트에서 가상 정보로 두 프레임을 촬영하고 동일 결과의 중복 여부, 조회 직후 접근, 서명 링크 만료와 삭제 예약 실행을 확인합니다. HTTPS iPad Safari에서 카메라 전면 권한, 중단 후 현재 컷 재개, 20팀 연속 촬영을 확인합니다. 학생용 실제 Pages 링크로 iOS와 Android에서 사진 저장 동작을 확인합니다.

조회 권한은 학번이 정확히 일치하는지로 결정됩니다. 학번을 알고 있는 다른 사람에게도 일치하는 사진이 표시됩니다. 학교와 운영자가 촬영, 보관, 공유 범위와 삭제 예정일을 확정하고 참가자에게 안내해야 합니다. 조회 키는 서버 HMAC으로 사진 테이블에 저장하고 사진은 비공개 버킷에 보관합니다. 사진별 서명 URL은 최대 5분 동안 유효하고 서버에서 매 요청의 서명 및 만료를 검증합니다.
