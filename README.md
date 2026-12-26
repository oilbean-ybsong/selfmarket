# 셀프마켓

직접 만든 앱과 프로그램을 올려두고 링크로 내려받는 곳입니다.

## 파일 올리기

[관리자 화면](https://oilbean-ybsong.github.io/selfmarket/admin.html)에 GitHub 액세스 키로 로그인해 올립니다.
키는 이 저장소만 선택하고 **Contents: Read and write** 권한을 줍니다. 키를 아는 사람은 파일을 바꿀 수 있으니 공유하지 마세요.

앱 이름이 같으면 한 앱의 여러 버전으로 묶입니다. 한 번에 500MB까지 올릴 수 있습니다.
더 큰 파일(2GB 미만)은 Releases에서 직접 올리세요.

## 구조

- `index.html`: 다운로드 화면. 릴리스 목록을 GitHub API로 읽습니다.
- `admin.html`, `admin.css`, `admin.js`: 관리자 화면.
- `.github/workflows/publish.yml`: 브라우저에서는 릴리스 파일을 직접 올리기 어려워, 관리자 화면이 임시 브랜치에 나눠 올린 파일을 합쳐 릴리스로 게시합니다.

- `android/`: 셀프마켓 안드로이드 앱. 위 웹 화면을 그대로 보여주고, apk 설치와 업데이트를 맡습니다.

앱 빌드: `cd android && gradle -Psigning=서명정보.properties assembleRelease`
서명 키는 저장소에 없습니다. 새 버전은 반드시 같은 키로 서명해야 업데이트됩니다.

## 주의

공개 저장소이므로 누구나 파일을 받을 수 있습니다. 비밀번호나 API 키가 든 파일은 올리지 마세요.
