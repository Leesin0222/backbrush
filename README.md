<p align="center">
  <img src="docs/hero.png" alt="같은 장면의 원본과 1비트 디더 결과를 사선으로 나눠 보여주는 이미지" width="100%">
</p>

<p align="center">
  <img src="src/brand/bayer-idle.png" alt="분홍색 픽셀 고슴도치 바이어" width="132">
</p>

<h1 align="center">Backbrush</h1>

<p align="center">
  이미지, 영상, 웹캠 입력을 디더링하는 웹 앱입니다.<br>
  브라우저에서 실행되며, 파일은 외부 서버에 저장하지 않습니다.
</p>

<p align="center">
  <a href="https://yongjincompany.com/backbrush/"><b>바로 열기 ↗</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#기능">기능</a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#단축키">단축키</a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#개발">개발</a>
</p>

<p align="center">
  <a href="https://github.com/Leesin0222/backbrush/actions/workflows/ci.yml"><img src="https://github.com/Leesin0222/backbrush/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

<br>

<p align="center">
  <img src="docs/looks.png" alt="같은 장면을 여섯 가지 프리셋으로 디더링한 결과를 실제 크기로 잘라 모은 그리드" width="100%">
</p>
<p align="center"><sub>같은 장면에 프리셋 6개를 적용한 결과입니다. 내보낸 파일을 축소하지 않고 잘랐습니다.</sub></p>

<br>

## 기능

<table>
<tr>
<td width="50%" valign="top">

**디더 37종, 프리셋 15종**\
에러 디퓨전 17종, 오더드 8종, 패턴 8종과 CMYK, ASCII를 지원합니다.<br>`G`는 알고리즘, `P`는 프리셋을 현재 이미지로 비교하는 창을 엽니다.

</td>
<td width="50%" valign="top">

**감마 보정**\
픽셀을 실제 밝기 기준으로 섞어 원본의 톤을 유지합니다.<br>끄면 기존 sRGB 방식으로 처리합니다.

</td>
</tr>
<tr>
<td valign="top">

**팔레트**\
기본 팔레트 18종을 제공합니다.<br>이미지에서 색을 추출하거나 그라디언트, HEX 코드, Lospec 팔레트로 만들 수 있습니다.

</td>
<td valign="top">

**이펙트 14종**\
블룸, CRT, 스캔라인, 색수차, 픽셀 정렬, 글리치 등이 있습니다.<br>목록 위에서부터 순서대로 적용됩니다.

</td>
</tr>
<tr>
<td valign="top">

**애니메이션**\
노이즈, 스크롤, 회전, 톤 변화를 시간에 따라 줄 수 있습니다.<br>모든 슬라이더는 키프레임을 지원하고, 커브 편집기에서 키를 끌어 시간과 값을 바꿉니다.

</td>
<td valign="top">

**영상, 웹캠**\
영상의 fps를 자동으로 맞추고, 내보낼 때는 WebCodecs로 프레임을 하나씩 디코딩해 빠지는 프레임이 없습니다.<br>지정한 구간을 원본 오디오와 함께 MP4나 WebM으로 내보냅니다.

</td>
</tr>
<tr>
<td valign="top">

**마스크**\
브러시, 비슷한 색을 고르는 자동 선택, 밝기 범위로 디더를 적용할 영역을 정합니다.<br>가장자리를 부드럽게 할 수 있고 실행 취소를 지원합니다. 나머지 영역은 원본으로 두거나 투명하게 처리합니다.

</td>
<td valign="top">

**글자**\
ASCII, 직접 입력한 문자, 문장을 이어 쓰는 텍스트 초상화 모드가 있습니다.<br>한글도 사용할 수 있습니다.

</td>
</tr>
<tr>
<td valign="top">

**내보내기**\
PNG, JPG, WebP, SVG, GIF, APNG, 움직이는 WebP, MP4, WebM, 스프라이트 시트를 지원합니다.<br>리소그래프나 실크스크린 인쇄용으로 잉크마다 판을 나눠 내보낼 수 있고, 팔레트는 .hex, .gpl, .ase로 저장합니다.

</td>
<td valign="top">

**성능**\
미리보기는 디더와 이펙트 모두 WebGL2로 처리합니다. 4K 오더드 디더 미리보기는 약 30ms가 걸립니다.<br>내보내기는 여러 워커에서 병렬로 처리하고, GPU 결과가 CPU와 픽셀 단위로 같을 때만 GPU를 씁니다.

</td>
</tr>
<tr>
<td valign="top">

**비교, 공유, 저장**\
원본뿐 아니라 다른 프리셋이나 고정해 둔 룩을 나란히 놓고 비교합니다. 설정은 링크로 공유하며, 링크에 이미지는 포함되지 않습니다.<br>프로젝트 파일에는 원본, 마스크, 키프레임이 함께 저장됩니다.

</td>
<td valign="top">

**지원 환경**\
Chrome, Safari, Firefox에서 자동으로 테스트합니다. 오프라인에서도 동작하며 앱으로 설치할 수 있습니다.<br>다크와 라이트 테마는 시스템 설정을 따르고 직접 바꿀 수도 있습니다. 휴대폰에서는 설정 패널이 아래에서 올라오는 시트로 바뀌고, 키보드와 스크린 리더로도 쓸 수 있습니다.

</td>
</tr>
</table>

<br>

<p align="center">
  <img src="docs/demo.gif" alt="하프톤 망점이 커졌다 작아지며 회전하는 애니메이션" width="560">
</p>
<p align="center"><sub>Breathing Halftone 프리셋입니다. 셀 크기와 각도에 키프레임을 걸었고, GIF는 앱에서 내보냈습니다.</sub></p>

<br>

<p align="center">
  <img src="docs/app.png" alt="Backbrush 편집 화면" width="100%">
</p>

<br>

## 단축키

<details>
<summary>전체 보기</summary>
<br>

| 키 | 동작 |
| --- | --- |
| `Space` | 재생, 일시정지 |
| `G` | 알고리즘 갤러리 |
| `P` | 프리셋 갤러리 |
| `B` | 비교 (왼쪽에 원본, 프리셋, 고정한 룩) |
| `M` | 마스크 칠하기 |
| `K` | 키프레임 커브 편집기 |
| `R` | 무작위 룩 |
| `,` `.` | 이전, 다음 알고리즘 |
| `[` `]` | 픽셀 크기 줄이기, 키우기 |
| `F` `1` `2` | 화면 맞춤, 100%, 200% |
| `+` `-` | 확대, 축소 |
| `I` `O` | 영상 내보내기 구간의 시작과 끝을 재생 헤드 위치로 |
| `⌘O` `⌘S` `⌘E` | 열기, 프로젝트 저장, 내보내기 |
| `⌘Z` `⇧⌘Z` | 실행 취소, 다시 실행 |

</details>

<br>

## 개발

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 유닛 테스트, 번역 누락 검사
npm run e2e        # Chrome, Firefox, WebKit E2E 테스트
npm run build      # 타입 검사 후 빌드
npm run size       # 빌드 크기 예산 검사
npm run lighthouse # 접근성, 성능, SEO 점수 검사 (빌드 후)
```

TypeScript와 Vite로 작성했으며 UI 프레임워크는 사용하지 않습니다.
디더 엔진은 DOM에 의존하지 않으므로 워커와 테스트에서 같은 코드로 실행됩니다.
서비스 워커는 빌드할 때 생성되며 오프라인 실행을 담당합니다.
CI는 테스트와 함께 빌드 크기 예산(`size-budget.json`)과 Lighthouse 점수를 확인합니다.
`main`에 머지하면 테스트를 거쳐 GitHub Pages에 배포됩니다.

<details>
<summary>구조</summary>
<br>

```
src/
  engine/            디더 엔진 (DOM 미사용)
    dither.ts          알고리즘 목록과 디스패치, CMYK 하프톤
    diffusion.ts       에러 디퓨전 커널, Riemersma
    thresholds.ts      Bayer, 클러스터, 블루 노이즈 행렬과 패턴 함수
    ascii.ts           글자 디더링과 내장 비트맵 폰트
    palette.ts         최근접 색 탐색, k-means 추출, 그라디언트
    effects.ts         이펙트 스택
    keyframes.ts       키프레임 보간, 값 범위
    selection.ts       자동 선택, 밝기 범위 선택
    demux.ts           MP4, WebM 디먹서 (WebCodecs 디코딩용)
    pipeline.ts        키프레임 → 보정 → 디더 → 마스크 → 이펙트 → 알파
    svg.ts / gif.ts    벡터 내보내기, 프레임 차분 GIF
    apng.ts, webp-anim.ts, spritesheet.ts, plates.ts, palette-files.ts
                       APNG, 움직이는 WebP, 스프라이트 시트, 인쇄용 판, 팔레트 파일
  worker/            렌더 워커, WebGL2 디더와 이펙트
  app/               UI
    app.ts             상태, 소스, 재생, 미리보기 루프
    sidebar.ts         사이드바
    export-controller.ts, presets-controller.ts, project.ts,
    keyframes-ui.ts, curves.ts, mask.ts, palette-library.ts, chrome.ts,
    sheet.ts, video-reader.ts, input.ts
    intro.ts, tour.ts  첫 방문 소개 화면과 사용법 안내
    theme.ts           다크, 라이트 테마
  brand/             바이어 그림과 브랜드 컬러
    i18n.ts            한국어와 영어
tests/               유닛 테스트 (vitest)
e2e/                 E2E 테스트 (Playwright)
scripts/             샘플 장면, 링크 미리보기 카드, README 이미지 렌더러
```

알고리즘이나 이펙트를 추가하려면 `ALGORITHMS` 또는 `EFFECTS`에 파라미터 정의와 함께 등록합니다.
사이드바 컨트롤은 이 정의를 기준으로 자동 생성됩니다.

</details>

<details>
<summary>브랜드</summary>
<br>

마스코트는 분홍색 고슴도치 바이어(Bayer)입니다. 고슴도치의 등이 솔처럼 생겨서 Backbrush라는 이름과 이어지고, 이름은 디더링의 Bayer 행렬에서 따왔습니다.
빈 화면, 로딩, 내보내기 완료, 오프라인 상태에 각각 다른 포즈로 나오고, 가만히 있을 때는 숨을 쉬며 가끔 눈을 깜빡입니다.
처음 방문하면 소개 화면과 3단계 사용법 안내를 보여 주고, 로고를 누르면 소개 화면을 다시 볼 수 있습니다.

<img src="docs/brand.png" alt="바이어의 포즈, 브랜드 컬러, 워드마크, 앱 아이콘을 모은 브랜드 보드" width="100%">

| 색 | 값 | 쓰임 |
| --- | --- | --- |
| Ink | `#0E0E10` | 배경 |
| Paper | `#F1EDE3` | 메인 컬러, 버튼과 선택 상태 (라이트 테마에서는 배경) |
| Riso Pink | `#FF4F9A` | 바이어, 키프레임과 강조 |
| Cream | `#FFF4DC` | 바이어의 얼굴과 배 |

화면은 잉크와 종이색으로만 만들고, 색은 바이어의 핑크 하나만 씁니다.

그림 원본은 `src/brand/`에 있고, 브랜드 보드와 앱 아이콘은 `node scripts/render-brand.mjs`로 다시 만듭니다.

</details>

<details>
<summary>샘플 이미지</summary>
<br>

기본 샘플은 사진이 아니라 `scripts/render-sample.mjs`로 렌더링한 3D 장면이므로 저작권 문제가 없습니다.
디더 결과가 잘 드러나도록 하늘 그라디언트, 하이라이트, 반사, 체커 바닥을 넣었습니다.
README 이미지와 링크 미리보기 이미지도 앱에서 내보낸 결과입니다.

```bash
npm run render:sample          # 샘플 장면 (ffmpeg 필요)
node scripts/render-og.mjs     # 링크 미리보기 카드
node scripts/render-docs.mjs   # README 이미지
```

</details>

<br>

<p align="center"><sub>Backbrush</sub></p>
