<p align="center">
  <img src="docs/hero.png" alt="같은 장면의 원본과 1비트 디더 결과를 사선으로 나눠 보여주는 이미지" width="100%">
</p>

<h1 align="center">Backbrush</h1>

<p align="center">
  <b>브라우저 안의 디더링 스튜디오.</b><br>
  사진, 영상, 웹캠을 점의 질감으로 다시 그립니다.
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
<p align="center"><sub>장면 하나, 프리셋 여섯 개. 앱에서 내보낸 결과를 축소 없이 잘라 붙였습니다.</sub></p>

<br>

설치할 것이 없습니다. 링크를 열고 이미지를 끌어다 놓으면 됩니다.
모든 처리는 브라우저 안에서 끝나고, 이미지는 어디에도 올라가지 않습니다.

<br>

## 기능

<table>
<tr>
<td width="50%" valign="top">

**37가지 디더**\
에러 디퓨전 17종, 오더드 8종, 패턴 8종, CMYK 하프톤, ASCII.
`G`를 누르면 지금 보고 있는 이미지로 전부 나란히 비교합니다.

</td>
<td width="50%" valign="top">

**원본의 톤 그대로**\
감마 보정 디더링은 점을 실제 밝기 기준으로 섞어서 원본의 밝기를 지킵니다.
옛날 컴퓨터 같은 밝은 느낌을 원하면 끄면 됩니다.

</td>
</tr>
<tr>
<td valign="top">

**팔레트**\
기본 팔레트 18종, 이미지에서 색 추출, OKLab 그라디언트,
HEX 붙여넣기, Lospec 가져오기.

</td>
<td valign="top">

**이펙트 14종**\
블룸, CRT, 스캔라인, 색수차, 픽셀 정렬, 글리치.
쌓는 순서대로 적용되고, 드래그로 순서를 바꿉니다.

</td>
</tr>
<tr>
<td valign="top">

**움직이는 디더**\
노이즈 끓음, 패턴 스크롤과 회전, 톤 맥동.
모든 슬라이더는 ◇ 한 번으로 키프레임이 됩니다.

</td>
<td valign="top">

**영상과 웹캠**\
원본 fps를 알아서 맞추고, 구간을 잘라
원본 오디오와 함께 MP4나 WebM으로 내보냅니다.

</td>
</tr>
<tr>
<td valign="top">

**마스크**\
브러시로 칠한 곳에만 디더를 겁니다.
나머지는 원본 그대로 두거나 투명하게 비웁니다.

</td>
<td valign="top">

**글자로 그리기**\
내장 비트맵 폰트의 ASCII, 직접 고른 문자,
문장을 셀마다 이어 쓰는 텍스트 초상화. 한글도 됩니다.

</td>
</tr>
<tr>
<td valign="top">

**내보내기**\
PNG, JPG, WebP, GIF, MP4, WebM, 그리고 벡터 SVG.
SVG는 가장 어두운 색만 뽑아 플로터나 자수기에 바로 넣을 수 있습니다.

</td>
<td valign="top">

**빠르게**\
미리보기는 WebGL2로, 내보내기는 워커 여러 개에서 병렬로 처리합니다.
4K 오더드 디더 미리보기가 30ms 안팎입니다.

</td>
</tr>
<tr>
<td valign="top">

**공유와 저장**\
링크 한 줄에 룩을 담아 보냅니다.
프로젝트 파일에는 원본, 마스크, 키프레임까지 들어갑니다.

</td>
<td valign="top">

**어디서나**\
데스크톱과 모바일 모두 지원합니다. 모바일에서는 두 손가락으로 확대합니다.
한국어와 영어 UI를 지원합니다.

</td>
</tr>
</table>

<br>

<p align="center">
  <img src="docs/demo.gif" alt="하프톤 망점이 커졌다 작아지며 회전하는 애니메이션" width="560">
</p>
<p align="center"><sub>Breathing Halftone 프리셋. 셀 크기와 각도에 키프레임 두 개를 걸었고, GIF는 앱에서 그대로 내보냈습니다.</sub></p>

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
| `B` | 원본과 결과 비교 |
| `M` | 마스크 칠하기 |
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
npm test           # 엔진 유닛 테스트, 한국어 번역 누락 검사
npm run e2e        # 실제 Chrome으로 도는 E2E 테스트
npm run build      # 타입 체크와 프로덕션 빌드
```

TypeScript와 Vite로 만들었고 UI 프레임워크는 쓰지 않았습니다.
디더 엔진은 DOM에 의존하지 않는 순수 함수라서 워커와 테스트에서 같은 코드가 돕니다.
`main`에 머지되면 테스트를 거쳐 GitHub Pages로 자동 배포됩니다.

<details>
<summary>구조</summary>
<br>

```
src/
  engine/            디더 엔진. DOM 없이 워커와 테스트에서 그대로 돕니다.
    dither.ts          알고리즘 목록과 디스패치, CMYK 하프톤
    diffusion.ts       에러 디퓨전 커널, Riemersma
    thresholds.ts      Bayer, 클러스터, 블루 노이즈 행렬과 패턴 함수
    ascii.ts           글자 디더링과 내장 비트맵 폰트
    palette.ts         최근접 색 탐색, k-means 추출, 그라디언트
    effects.ts         이펙트 스택
    keyframes.ts       키프레임 보간
    pipeline.ts        키프레임 → 보정 → 디더 → 마스크 → 이펙트 → 알파
    svg.ts / gif.ts    벡터 내보내기, 프레임 차분 GIF
  worker/            렌더 워커와 WebGL2 경로
  app/               UI
    app.ts             상태, 소스, 재생, 미리보기 루프
    sidebar.ts         사이드바
    export-controller.ts, presets-controller.ts, project.ts,
    keyframes-ui.ts, mask.ts, palette-library.ts, chrome.ts, input.ts
    i18n.ts            한국어와 영어
tests/               유닛 테스트 (vitest)
e2e/                 E2E 테스트 (Playwright)
scripts/             샘플 장면, 링크 미리보기 카드, README 이미지 렌더러
```

알고리즘이나 이펙트는 `ALGORITHMS`나 `EFFECTS`에 파라미터 정의와 함께 한 줄 추가하면 됩니다.
UI 컨트롤은 정의를 보고 자동으로 만들어집니다.

</details>

<details>
<summary>이미지는 어디서 왔나요</summary>
<br>

기본 샘플은 사진이 아니라 `scripts/render-sample.mjs`로 직접 렌더한 3D 장면입니다.
그래서 저작권 걱정 없이 쓸 수 있습니다. 해 질 녘 조각 정원을 순수 JavaScript 레이마처로 그렸고,
디더링이 잘 드러나도록 넓은 하늘 그라디언트, 강한 하이라이트, 반사, 원근이 있는 체커 바닥을 넣었습니다.

이 README의 이미지와 링크 미리보기 카드도 모두 앱 자체의 내보내기 결과입니다.

```bash
npm run render:sample          # 샘플 장면 (ffmpeg 필요)
node scripts/render-og.mjs     # 링크 미리보기 카드
node scripts/render-docs.mjs   # README 이미지
```

</details>

<br>

<p align="center"><sub>▚ Backbrush</sub></p>
