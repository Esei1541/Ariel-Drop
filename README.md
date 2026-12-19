<p align="center">
  <img src=".github/banner.png" alt="ArielDrop 타이틀 배너" width="100%" />
</p>

# ArielDrop

개인 서버 사용자를 위한 셀프 호스팅 파일 공유 프로그램입니다.
직접 운영하는 서버를 경유해 PC 웹과 Android 기기 사이에서 파일 묶음을 주고받을 수 있습니다.

## 주요 기능

- **공유 코드 없는 파일 목록**: 단독 사용자 전용으로, 업로드한 파일 묶음을 게시물 목록에서 바로 다운로드하거나 삭제할 수 있습니다.
- **FIFO 자동 용량 관리**: 파일 종류와 개수 제한 없이 업로드할 수 있습니다. 전체 용량 상한(기본 30GB)에 도달하면 오래된 묶음부터 DB와 디스크에서 자동으로 삭제합니다. 단일 묶음이 전체 상한을 넘으면 기존 묶음을 삭제하지 않고 `413`으로 거부합니다.
- **다양한 다운로드 방식**: 개별 파일 다운로드(HTTP `Range` 이어받기 지원), 묶음 전체 원본 저장, 임시 압축 파일을 디스크에 남기지 않는 실시간 스트리밍 ZIP 다운로드를 지원합니다.
- **이미지 썸네일과 미리보기**: `sharp` 기반 썸네일과 최대 1600px WebP 프리뷰 캐시, 애니메이션 GIF/WebP/AVIF 재생을 지원합니다.
- **내부/외부 리스너 분리와 기기 화이트리스트**:
  - 내부 리스너(Tailnet 전용): 웹 정적 파일 서빙, 공용 API, 기기 승인 및 차단 관리 API
  - 외부 리스너(공개 HTTPS/Funnel용): 기기 등록 API와 승인된 기기 전용 공용 API만 노출
- **Android 앱과 인앱 자동 업데이트**: Android Keystore ECDSA P-256 서명 인증, 공유 시트 업로드, 포트 자동 탐색, 서명된 release APK 기반 인앱 자동 업데이트를 지원합니다.

## 디렉터리 구조

- `backend/`: TypeScript, Fastify, Node 24 내장 SQLite(`node:sqlite`), `sharp`, `archiver` 기반 백엔드 서버
- `web/`: React, Vite, TypeScript, Tailwind CSS 기반 웹 클라이언트
- `android/`: Kotlin, Jetpack Compose 기반 Android 앱
- `assets/`: 앱과 웹에서 함께 쓰는 캐릭터 이미지와 대사 리소스
- `scripts/`: Android release 서명 키 생성 및 업데이트 APK 게시 스크립트

## 사전 요구사항

- **백엔드와 웹**: Node.js 24 이상, `pnpm`
- **Android 빌드**: JDK 17, Android SDK(`compileSdk = 37`, `minSdk = 26`, `targetSdk = 36`)
- **외부 접속 구성(권장)**: Tailscale Serve(내부 리스너용)와 Tailscale Funnel(외부 리스너용), 또는 이에 준하는 HTTPS 리버스 프록시

## 1. 백엔드와 웹 설치 및 실행

### 환경 변수 설정

`backend/.env.example`을 복사해 `backend/.env`를 만들고 본인 서버 환경에 맞게 수정합니다.

```bash
cp backend/.env.example backend/.env
```

주요 환경 변수:

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `INTERNAL_HOST` / `INTERNAL_PORT` | `127.0.0.1` / `8780` | 사설망(Tailnet) 전용 내부 리스너 주소와 포트 |
| `EXTERNAL_HOST` / `EXTERNAL_PORT` | `127.0.0.1` / `8781` | 공개 HTTPS(Funnel) 전용 외부 리스너 주소와 포트 |
| `TRUST_PROXY` | `1` | 앞단 리버스 프록시(Tailscale 등) 경유 단계 수 |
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

## 2. 리버스 프록시 연동 예시 (Tailscale Serve / Funnel)

관리 API와 웹이 포함된 내부 리스너(`8780`)는 사설망(Tailnet)에만 열고, 외부 리스너(`8781`)만 공개 HTTPS로 연결합니다.

```bash
# 사설망(Tailnet) 전용 웹 및 기기 관리
tailscale serve --bg --https=8443 http://127.0.0.1:8780

# 외부 공개 HTTPS (승인된 Android 앱 서명 요청만 허용)
tailscale funnel --bg --https=10000 http://127.0.0.1:8781
```

이 구성에서:
- PC/모바일 웹과 기기 승인 관리는 사설망 주소(`https://<your-host>:8443`)로 접속합니다.
- Android 앱은 외부 공개 주소(`https://<your-host>:10000`)로 연결합니다.

## 3. Android 앱 빌드와 서버 주소 설정

서버 주소를 코드에 하드코딩하지 않고, 빌드 시 `local.properties`에서 주입하거나 미설정 상태로 빌드해 앱 실행 시 직접 입력할 수 있습니다.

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
2. 사설망(Tailnet)에서 웹 클라이언트(`https://<your-host>:8443`)의 기기 관리 화면으로 이동합니다.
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

이 프로젝트 전체(소스 코드 및 캐릭터 에셋 포함)는 **[PolyForm Noncommercial License 1.0.0](LICENSE)**을 따릅니다.

- **허용**: 개인적인 사용, 학습, 수정, 비상업적 목적의 공유와 재배포
- **금지**: 유료 판매, 영리 서비스 운영, 회사 업무 활용 등 모든 상업적 이용

자세한 조건은 [LICENSE](LICENSE) 파일을 참고하세요.
