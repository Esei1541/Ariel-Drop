<p align="center">
  <img src=".github/banner.png" alt="ArielDrop 타이틀 배너" width="100%" />
</p>

# ArielDrop

ArielDrop은 개인 서버 사용자를 위한 셀프 호스팅 파일 공유 프로그램입니다.
직접 운영하는 서버를 경유해 PC와 Android 기기 등 디바이스간 파일 공유를 지원합니다.

## 주요 기능

- **PIN 없는 파일 공유**: PIN이나 URL 입력 없이 업로드한 파일을 목록에서 바로 다운로드하거나 삭제할 수 있습니다.
- **자동 용량 관리**: 파일 종류와 개수 제한 없이 업로드할 수 있습니다. 전체 용량 상한(기본 30GB)에 도달하면 오래된 묶음부터 DB와 디스크에서 자동으로 삭제합니다. 단일 묶음이 전체 상한을 넘으면 기존 묶음을 삭제하지 않고 `413`으로 거부합니다.
- **다양한 다운로드 방식**: 개별 파일 다운로드, 전체 원본 저장, 실시간 스트리밍 ZIP 다운로드를 지원합니다.
- **이미지 썸네일과 미리보기**: `sharp` 기반 썸네일과 최대 1600px WebP 프리뷰 캐시, 애니메이션 GIF/WebP/AVIF 재생을 지원합니다.
- **내부/외부 리스너 분리와 기기 화이트리스트**:
  - 내부 리스너(사설망 전용): 웹 정적 파일 서빙, 공용 API, 기기 승인 및 차단 관리 API
  - 외부 리스너(공개 HTTPS용): 기기 등록 API와 승인된 기기 전용 공용 API만 노출
- **Android 앱과 인앱 자동 업데이트**: Android Keystore ECDSA P-256 서명 인증, 공유 시트 업로드, 포트 자동 탐색, 서명된 release APK 기반 인앱 자동 업데이트를 지원합니다.

## 디렉터리 구조

- `backend/`: TypeScript, Fastify, Node 24 내장 SQLite(`node:sqlite`), `sharp`, `archiver` 기반 백엔드 서버
- `web/`: React, Vite, TypeScript, Tailwind CSS 기반 웹 클라이언트
- `android/`: Kotlin, Jetpack Compose 기반 Android 앱
- `assets/`: 앱과 웹에서 함께 쓰는 캐릭터 이미지와 대사 리소스
- `scripts/`: Android release 서명 키 생성 및 업데이트 APK 게시 스크립트

## 사전 요구사항

- **백엔드/웹**: Node.js 24 이상, `pnpm`
- **Android 빌드**: JDK 17, Android SDK(`compileSdk = 37`, `minSdk = 26`, `targetSdk = 36`)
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
| `MAX_STORAGE_BYTES` | `32212254720` | 전체 저장 용량 상한(바이트, 기본 30GiB) |
| `WEB_DIST_DIR` | `../web/dist` | 내부 리스너에서 서빙할 웹 빌드 결과물 경로 |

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
- **외부 리스너(`http://127.0.0.1:8781`)**: 승인된 Android 앱의 서명 요청과 기기 등록만 허용합니다. 외부에서 접속할 공개 HTTPS 리버스 프록시에 연결합니다.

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

## 4. 최초 기기 등록과 승인

1. Android 앱에서 기기 이름(미설정 빌드의 경우 서버 주소 포함)을 입력하고 `기기 등록`을 누릅니다.
2. 사설망에서 웹 클라이언트의 기기 관리 화면으로 이동합니다.
3. 대기 중인 기기의 키 지문을 확인한 뒤 `승인`을 누르면 Android 앱이 자동으로 연결됩니다.

## 5. 개발 및 테스트 명령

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
```

## 라이선스

이 프로젝트는 **[PolyForm Noncommercial License 1.0.0](LICENSE)**을 따릅니다.

- **허용**: 개인적인 사용, 학습, 수정, 비상업적 목적의 공유와 재배포
- **금지**: 유료 판매, 영리 서비스 운영, 회사 업무 활용 등 상업적 이용

자세한 조건은 [LICENSE](LICENSE) 파일을 참고하세요.
