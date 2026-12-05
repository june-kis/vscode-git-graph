# Git Graph VS Code Extension Fork

이 저장소는 [원본 Git Graph 소스](https://github.com/mhutchie/vscode-git-graph)를 기반으로 한 개인 포크입니다.

## Fork Changes

### Unreleased - 2026-11-28

* **성능 최적화**
  * 그래프 직선 병합 로직을 `O(n)` 단일 패스로 개선하고, 커밋 노드 마우스 이벤트를 상위 `<svg>` 이벤트 위임으로 전환했습니다.
  * 인라인 커밋 상세 뷰 높이 리사이즈에 `requestAnimationFrame` 쓰로틀링을 적용하고, 대량 커밋 환경에서 SVG 뷰포트 클리핑 렌더링을 도입했습니다.
  * 불변 커밋 상세 정보 및 커밋 비교 결과에 LRU 캐시를 적용하고, 중복 커밋 조회 시 이전 실행 중인 Git 프로세스를 중단하도록 개선했습니다.
* **`git-bahn/git-graph` 스타일 UI 및 브랜치 모델 추가**
  * `git-graph.graph.style`에 `"rail"` 옵션을 추가했습니다 (직각 라운드 연결선, 병합 방향 화살표, 일반/머지 커밋 노드 구분, 노드 Halo 및 교차선 브릿지).
  * `git-graph.graph.branchingModel`(`"none"` | `"git-flow"` | `"simple"`) 옵션으로 브랜치 역할별 고정 레인 및 시맨틱 색상을 지원합니다.
  * `git-graph.referenceLabels.style`(`"badge"` | `"minimal"`) 옵션으로 `(develop)`, `(master)` 형태의 미니멀 브랜치 라벨을 지원합니다.
* **스타일 프리셋 커맨드 추가**
  * VS Code Command Palette에 `Git Graph: Select Graph Style...`(`git-graph.selectGraphStyle`) 커맨드를 추가해 그래프 스타일 프리셋 선택 및 열린 뷰 즉시 반영을 지원합니다.

### 1.30.6 - 2026-12-05

* File History Diff에 변경 위치 표시줄과 이전/다음 변경점 이동 기능을 추가했습니다.
* 대용량 파일의 일부 변경이 전체 삭제 및 추가로 표시되던 문제를 수정했습니다.

### 1.30.5 - 2026-11-25

* 변경 파일 목록 복사 시 삭제, 파일명 변경, 신규 추가, 변경 유형별 제목과 파일 경로를 구분해 복사하도록 개선했습니다.

### 1.30.4 - 2026-11-25

* Windows에서 커밋 상세 화면 우측 컨트롤 바의 스크롤바가 변경 파일 목록 복사 아이콘을 가리던 문제를 수정했습니다.

### 1.30.3 - 2026-10-29

* 커밋 상세 화면(Commit Details View) 높이가 낮을 때 우측 컨트롤 바의 아이콘이 잘리지 않도록 최소 높이 및 스크롤 처리를 개선하고, Windows에서 스크롤바가 변경 파일 목록 복사 아이콘을 가리는 문제를 수정했습니다.
* 변경 파일 목록 복사 시 파일 정렬 순서가 화면의 파일 트리/리스트 정렬 순서와 일치하도록 개선했습니다.
* 웹뷰 번들 패키징 스크립트의 비동기 경쟁 조건 및 OS별 줄바꿈 처리 문제를 수정하고, ESLint 줄바꿈 강제 규칙을 완화했습니다.
* CI 아티팩트 업로드 및 GitHub Release 자동화 워크플로를 정비했습니다.

### 1.30.2 - 2026-09-11

* 파일 변경 watcher가 삭제된 일반 파일 경로를 저장소 삭제 경로로 오인하지 않도록 수정했습니다.
* 확장 활성화 후 파일을 열거나 변경할 때 `파일경로/파일명.git` 형태의 잘못된 Git 경로를 계속 찾다가 콘솔 오류가 발생할 수 있던 문제를 방지했습니다.
* 위 동작을 검증하는 `RepoManager` 회귀 테스트를 추가했습니다.

### 1.30.1 - 2026-09-11

* 커밋 상세 화면에 변경된 파일 목록을 클립보드로 복사하는 `Copy Changed File List to Clipboard` 기능을 추가했습니다.
* 내부 빌드 툴체인(TypeScript, ESLint, Jest)을 최신 버전으로 업그레이드했습니다.
* GitHub 아바타 URL을 잘못 조합하던 잠재적 버그를 수정했습니다.

## Original Source

원본 프로젝트의 전체 기능 설명, 사용법, 설정 문서는 아래 링크에서 확인할 수 있습니다.

* [mhutchie/vscode-git-graph](https://github.com/mhutchie/vscode-git-graph)
