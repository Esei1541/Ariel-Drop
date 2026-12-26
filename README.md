<p align="center">
  <img src=".github/banner.png" alt="ArielDrop 타이틀 배너" width="100%" />
</p>

# ArielDrop

ArielDrop은 개인 서버 사용자를 위한 셀프 호스팅 파일 공유 프로그램입니다.
직접 운영하는 서버를 경유해 PC와 Android 기기 등 디바이스간 파일 공유를 지원합니다.

## 주요 기능

- **PIN 없는 파일 공유**: PIN이나 URL 입력 없이 업로드한 파일을 목록에서 바로 다운로드하거나 삭제할 수 있습니다.
- **자동 용량 관리**: 파일 종류와 개수 제한 없이 업로드할 수 있습니다. 설정 화면에서 스토리지를 추가하고 스토리지마다 용량(기본 30GB)을 정할 수 있으며, 용량이 차면 그 스토리지의 오래된 묶음부터 DB와 디스크에서 자동으로 삭제합니다.
- **다양한 다운로드 방식**: 개별 파일 다운로드, 전체 원본 저장, 실시간 스트리밍 ZIP 다운로드를 지원합니다.
- **이미지 썸네일과 미리보기**: `sharp` 기반 썸네일과 최대 1600px WebP 프리뷰 캐시, 애니메이션 GIF/WebP/AVIF 재생을 지원합니다.
- **다운로드 목록 관리**: 검색, 태그, 북마크 기능으로 업로드한 파일을 쉽게 분류하고 관리할 수 있습니다.
- **디바이스 간 직접 전송**: 사전 승인된 디바이스로 파일을 즉시 전송 가능합니다.
- **외부 공유 링크**: 앱을 설치하지 않은 사람에게 묶음 하나를 링크로 공유할 수 있습니다. 만료 시간, 최대 다운로드 횟수, 비밀번호를 정하고 언제든 회수할 수 있습니다.
- **내부/외부 리스너 분리와 기기 화이트리스트**:
  - 내부 리스너(사설망 전용): 웹 정적 파일 서빙, 공용 API, 기기 승인 및 차단 관리 API
  - 외부 리스너(공개 HTTPS용): 기기 등록 API, 승인된 기기 전용 공용 API, 외부 공유 페이지만 노출
- **Android / Desktop 앱 지원**: 파일 수신 및 외부망에서 접속 용도의 Android / Windows / MacOS 설치 앱을 지원합니다.

## 디렉터리 구조

- `backend/`: TypeScript, Fastify, Node 24 내장 SQLite(`node:sqlite`), `sharp`, `archiver` 기반 백엔드 서버
- `web/`: React, Vite, TypeScript, Tailwind CSS 기반 웹 클라이언트
- `android/`: Kotlin, Jetpack Compose 기반 Android 앱
- `desktop/`: Tauri v2 기반 macOS 및 Windows 데스크톱 앱
- `assets/`: 앱과 웹에서 함께 쓰는 캐릭터 이미지와 대사 리소스
- `scripts/`: Android release 서명 키 생성, APK 및 데스크톱 업데이트 게시 스크립트
- `.github/workflows/`: macOS 및 Windows 데스크톱 앱 빌드용 GitHub Actions 워크플로

## 사전 요구사항

- **백엔드/웹**: Node.js 24 이상, `pnpm`
- **Android 빌드**: JDK 17, Android SDK(`compileSdk = 37`, `minSdk = 26`, `targetSdk = 36`)
- **데스크톱 빌드**: Node.js 24 이상, `pnpm`, Rust stable 툴체인
- **네트워크 구성(권장)**: 내부 리스너용 사설망(LAN, VPN 등)과 외부 리스너용 HTTPS 리버스 프록시

## 1. 백엔드와 웹 설치 및 실행

### 환경 변수 설정

`backend/.env.example`을 복사해 `backend/.env`를 만들고 본인 서버 환경에 맞게 수정합니다.

```bash
cp backend/.env.example backend/.env
```

주요 환경 변수:

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `INTERNAL_HOST` / `INTERNAL_PORT` | `127.0.0.1` / `8780` | 사설망 전용 내부 리스너 주소와 포트 |
| `EXTERNAL_HOST` / `EXTERNAL_PORT` | `127.0.0.1` / `8781` | 공개 HTTPS 전용 외부 리스너 주소와 포트 |
| `TRUST_PROXY` | `1` | 앞단 리버스 프록시 경유 단계 수 |
| `DATA_DIR` | `./data` | SQLite DB, 업로드 파일, 썸네일, 릴리즈 APK 저장 경로 |
| `MAX_STORAGE_BYTES` | `32212254720` | 처음 만들어지는 스토리지의 용량(바이트, 기본 30GiB). 이후에는 설정 화면에서 변경 |
| `DIRECT_TRANSFER_MAX_STORAGE_BYTES` | `10737418240` | 직접 전송 임시 저장 용량 상한(바이트, 기본 10GiB) |
| `DIRECT_TRANSFER_TTL_SEC` | `259200` | 직접 전송 임시 파일 보관 시간(초, 기본 72시간) |
| `FCM_SERVICE_ACCOUNT_PATH` | 미설정 | Android 직접 전송 푸시 알림용 Firebase 서비스 계정 JSON 경로(선택) |
| `WEB_DIST_DIR` | `../web/dist` | 내부 리스너에서 서빙할 웹 빌드 결과물 경로 |
| `SHARE_PAGE_DIR` | `../web/dist-share` | 외부 공유 페이지 빌드 결과물 경로 |

### 의존성 설치, 빌드, 실행

```bash
pnpm --dir backend install
pnpm --dir web install

pnpm --dir web run build
pnpm --dir backend run build

pnpm --dir backend start
```

기동 후 내부 리스너(`http://127.0.0.1:8780/healthz`)와 외부 리스너(`http://127.0.0.1:8781/healthz`)로 상태를 확인할 수 있습니다.

## 2. 네트워크와 리버스 프록시 구성

내부 리스너(`8780`)는 별도 로그인 없이 웹과 기기 관리 API를 제공하므로 사설망(LAN, VPN 등)에서만 접근할 수 있게 두고, 외부 리스너(`8781`)만 공개 HTTPS 리버스 프록시로 연결합니다.

- **내부 리스너(`http://127.0.0.1:8780`)**: PC/모바일 웹 접속과 기기 승인 및 차단 관리용입니다. 사설망 전용 리버스 프록시에 연결하거나, 필요하면 `INTERNAL_HOST`를 서버의 사설망 IP로 지정해 사용합니다.
- **외부 리스너(`http://127.0.0.1:8781`)**: 승인된 Android 및 데스크톱 앱의 서명 요청, 기기 등록, 외부 공유 페이지만 허용합니다. 외부에서 접속할 공개 HTTPS 리버스 프록시에 연결합니다.

### 외부 공유 주소

공유 링크는 기본으로 앱이 외부에서 접속하는 서버 주소의 `/share` 아래에 만들어집니다. 다른 도메인을 쓰려면 다음 순서로 설정합니다. 경로는 자유롭게 정하거나 생략할 수 있습니다.

1. 도메인(예: `https://files.example.com`)이나 그 아래 경로(예: `https://example.com/files`)를 공개 HTTPS 리버스 프록시로 외부 리스너에 연결합니다.
2. 설정 화면의 `외부 공유 주소`에서 `내 도메인`을 고르고 같은 주소를 저장합니다. 저장할 때 서버가 연결을 확인합니다.

## 3. Android 앱 빌드와 서버 주소 설정

빌드 시 서버 주소를 `local.properties`에서 주입할 수 있습니다. 미설정 상태로 빌드 시에는 앱 실행 시 직접 입력할 수 있습니다.

### 방법 A: `local.properties`에 기본 서버 주소 지정 (개인 배포용)

`android/local.properties.example`을 복사해 `android/local.properties`를 만들고 본인 외부 리스너 주소를 적습니다(`local.properties`는 `.gitignore`로 제외됩니다).

```bash
cp android/local.properties.example android/local.properties
```

`android/local.properties` 예시:

```properties
ariel.defaultServerUrl=https://your-server.example.com:10000
```

Gradle 옵션(`-ParielDefaultServerUrl=...`)이나 환경 변수(`ARIEL_DEFAULT_SERVER_URL`)로도 같은 값을 지정할 수 있습니다. 기본 주소가 포함된 빌드는 앱 첫 실행 시 해당 주소가 자동으로 채워지며, 기기 연결 화면의 `고급 설정 (서버 주소)`에서 필요 시 변경할 수 있습니다.

### 방법 B: `local.properties` 없이 빌드 (범용 배포용)

`ariel.defaultServerUrl`을 비워 두고 빌드하면 APK 안에 서버 주소가 포함되지 않습니다.

- 앱 첫 실행 시 기기 연결 화면에 서버 주소 입력칸이 바로 열리며, 사용할 서버 주소를 입력해 기기를 등록할 수 있습니다.
- 승인 이후에도 기기 연결 화면에서 서버 주소를 바로 확인하고 수정할 수 있습니다.

### 직접 전송 푸시 알림 설정 (선택)

`android/app/google-services.json`을 배치하고 백엔드 `FCM_SERVICE_ACCOUNT_PATH`를 설정하면 Android 직접 전송 푸시 알림을 사용할 수 있습니다.

### Debug / Release APK 빌드

```bash
# Debug APK 빌드
android/gradlew -p android :app:assembleDebug

# Release 서명 키 1회 생성 (~/.config/ariel-drop/release.keystore, signing.properties)
bash scripts/init-release-signing.sh

# Release APK 빌드 (생성된 서명 키 자동 적용)
android/gradlew -p android :app:assembleRelease
```

### 인앱 자동 업데이트 APK 게시

서명된 Release APK를 빌드해 서버 릴리즈 경로(`backend/data/releases/`)에 올리는 스크립트입니다. 배포 도중 불완전한 파일이 내려받아지지 않도록 임시 파일로 준비한 뒤 한 번에 교체해 게시합니다.

```bash
bash scripts/publish-apk.sh \
  --version-code 8 \
  --version-name 1.6.1 \
  --changelog "변경 사항 요약"
```

## 4. 데스크톱 앱 빌드와 자동 업데이트

macOS(Apple Silicon)와 Windows(x64) 데스크톱 앱을 지원합니다. 첫 실행 시 기기 이름과 서버 주소를 입력해 연결합니다.

### 로컬 빌드

```bash
pnpm --dir web install
pnpm --dir desktop install
pnpm --dir desktop exec tauri build
```

### GitHub Actions 빌드와 릴리즈

- `.github/workflows/desktop-build.yml` 워크플로를 수동 실행(`workflow_dispatch`)해 macOS(`.dmg`, `.app.tar.gz`)와 Windows(`-setup.exe`) 설치 파일을 빌드할 수 있습니다.
- `desktop-v<X.Y.Z>` 태그를 푸시하면 릴리즈 빌드와 통합 `SHA256SUMS.txt`가 포함된 Draft GitHub Release가 자동 생성됩니다.
- macOS 빌드는 임시 서명(`ad-hoc`)으로 생성되므로 첫 실행 시 시스템 설정의 개인정보 보호 및 보안에서 실행을 허용해야 합니다.

### 인앱 자동 업데이트 게시

Tauri 서명 키 쌍을 생성해 공개 키를 `desktop/src-tauri/tauri.conf.json`의 `plugins.updater.pubkey`에 설정하고, 비밀 키를 `~/.config/ariel-drop/desktop-updater.key`(또는 `ARIEL_DESKTOP_KEY`)에 보관합니다. `desktop/package.json`의 버전을 올리고 빌드한 뒤 아래 스크립트로 서버 릴리즈 경로(`backend/data/releases/desktop/`)에 게시합니다.

```bash
# GitHub Actions 실행 아티팩트를 내려받아 게시
bash scripts/publish-desktop.sh \
  --run <run-id> \
  --changelog "변경 사항 요약"

# 이미 내려받은 GitHub Actions 빌드 결과물로 게시
bash scripts/publish-desktop.sh \
  --from <build-dir> \
  --changelog "변경 사항 요약"
```

## 5. 최초 기기 등록과 승인

1. Android 앱(미설정 빌드의 경우 서버 주소 포함) 또는 데스크톱 앱(서버 주소 포함)에서 기기 이름을 입력하고 `기기 등록`을 누릅니다.
2. 사설망에서 웹 클라이언트의 기기 관리 화면으로 이동합니다.
3. 대기 중인 기기의 키 지문을 확인한 뒤 `승인`을 누르면 앱이 자동으로 연결됩니다.

## 6. 개발 및 테스트 명령

```bash
# 백엔드 타입 검사 및 테스트
pnpm --dir backend run typecheck
pnpm --dir backend test

# 웹 타입 검사 및 테스트
pnpm --dir web run typecheck
pnpm --dir web test

# Android 단위/UI 테스트 및 Lint
android/gradlew -p android :app:testDebugUnitTest
android/gradlew -p android :app:lintDebug

# 데스크톱 앱 코어 Rust 테스트
cargo test --manifest-path desktop/src-tauri/core/Cargo.toml
```

## FAQ

### Q. 서버는 제공하지 않나요?

ArielDrop은 개인 서버 사용자를 위한 셀프 호스팅 프로그램입니다. 공용 서버는 제공하지 않으므로 직접 운영하는 서버에 백엔드와 웹을 설치해 사용해야 합니다.

### Q. 앱은 직접 빌드해 사용해야 하나요?

네, 본인 환경과 서명 키에 맞춰 직접 빌드해 사용하는 것을 기본으로 합니다. Android 앱은 Gradle로 빌드할 수 있으며, 데스크톱 앱은 로컬 빌드 외에 저장소의 GitHub Actions 워크플로로 macOS와 Windows 설치 파일을 빌드할 수 있습니다.

### Q. UI에 캐릭터가 너무 부담스러운데 숨길 수 없나요?

씹덕이 아닌 자 내 프로그램을 사용할 자격이 없다.

## 라이선스

이 프로젝트는 **[PolyForm Noncommercial License 1.0.0](LICENSE)**을 따릅니다.

- **허용**: 개인적인 사용, 학습, 수정, 비상업적 목적의 공유와 재배포
- **금지**: 유료 판매, 영리 서비스 운영, 회사 업무 활용 등 상업적 이용

자세한 조건은 [LICENSE](LICENSE) 파일을 참고하세요.
