# backbrush

[![CI](https://github.com/Leesin0222/backbrush/actions/workflows/ci.yml/badge.svg)](https://github.com/Leesin0222/backbrush/actions/workflows/ci.yml)

**▶ 바로 써보기: https://yongjincompany.com/backbrush/** (main에 머지되면 자동 배포)

이미지·영상·애니메이션을 위한 레트로 디더링 스튜디오입니다. 브라우저에서 실행되며 설치가 필요 없습니다.
무거운 처리는 모두 Web Worker에서 돌아가므로 슬라이더를 움직여도 UI가 멈추지 않습니다.

## 기능

**디더링 알고리즘 37종**
- 에러 디퓨전 17종: Floyd–Steinberg, False Floyd–Steinberg, Jarvis–Judice–Ninke, Stucki, Burkes,
  Sierra / Two-Row / Lite, Atkinson, Stevenson–Arce, Fan, Shiau–Fan 1·2, Linear Streak H/V,
  Diagonal Drift, Riemersma(힐베르트 곡선). 서펜타인 스캔과 확산 강도를 지원합니다.
- 오더드 8종: Bayer 2/4/8/16, Clustered Dot 4/8, Blue Noise(void-and-cluster), Interleaved Gradient
- 패턴 8종: 하프톤 도트 / 다이아몬드 / 스퀘어, 라인 스크린, 크로스해치, 동심원, 웨이브 라인, 스파이럴.
  셀 크기와 각도를 조절할 수 있습니다.
- 그 외: Threshold, White Noise, CMYK 하프톤(4색 스크린 각도, 블랙 생성량, 망점 모양),
  ASCII / 글리프(내장 8×8 비트맵 폰트, 문자 세트 4종, 셀 단위 톤 디퓨전, 팔레트 컬러링)

**컬러**
- 감마 보정(linear light) 디더링이 기본으로 켜져 있습니다. 픽셀을 실제 밝기 기준으로 섞어서
  디더링된 영역의 밝기가 원본과 같게 유지됩니다. 끄면 기존 sRGB 방식처럼 중간톤이 밝게 나옵니다.
- 팔레트 매핑 두 가지: *Tone ramp*(밝기를 팔레트에 그라디언트 맵처럼 매핑)와
  *Nearest color*(OKLab / 가중 RGB / 유클리드 RGB 거리)
- 내장 팔레트 18종과 스와치 편집기(클릭으로 편집, 우클릭으로 삭제, 추가·반전·정렬)
- 이미지에서 팔레트 자동 추출(OKLab k-means++)
- 팔레트 가져오기 `.hex` / `.txt` / `.gpl`, 내보내기 `.hex`

**보정**: 밝기, 대비, 감마, 채도, 색조, 블랙·화이트 포인트, 블러, 샤픈, 반전, 픽셀 크기

**이펙트 스택 14종**: 순서를 바꾸고 켜고 끌 수 있습니다. 드래그 앤 드롭을 지원합니다.
"원본 해상도에서 이펙트 적용" 옵션을 켜면 업스케일한 뒤에 이펙트를 걸어서, 픽셀이 커도 스캔라인과 CRT 마스크가 선명합니다.
Bloom Glow, Chromatic Aberration, Scanlines, CRT Tube, Film Grain, Pixel Sort, Slice Glitch,
Block Corrupt, Wave Warp, Signal Smear, Camera Shake, Mirror, Edge Outline, Invert

**애니메이션**: 정지 이미지도 움직이게 만들 수 있습니다.
- 노이즈 boil(초당 재시드), 지터, 패턴 스크롤 X/Y, 패턴 회전, 톤 펄스, 스케일 펄스
- **키프레임**: 보정·디더·알고리즘·이펙트의 모든 숫자 파라미터를 시간에 따라 애니메이션할 수 있습니다.
  슬라이더의 ◇를 누르면 재생 헤드 위치에 키가 생기고, 재생 헤드를 옮겨 값을 바꾸면 키가 추가됩니다.
  보간은 구간별로 Linear / Ease in-out / Hold 중에 고릅니다. 타임라인의 ◆를 누르면 그 키로 이동합니다.
- 영상 파일과 웹캠 실시간 입력을 모두 지원하며, 타임라인 스크럽과 재생이 가능합니다.

**내보내기**
- PNG / JPG / WebP. 니어리스트 네이버 업스케일 1–8×를 지원합니다.
- SVG 벡터. 같은 색 픽셀을 가로 런으로 합친 뒤, 위아래로 같은 런을 직사각형으로 다시 합치고 상대 좌표로 기록합니다.
  이전 방식보다 23–39% 작습니다. 배경 투명 옵션과 가장 어두운 색만 내보내는 옵션(플로터·자수·커팅용)이 있습니다.
- 애니메이션 GIF. 이전 프레임과 같은 픽셀은 투명으로 처리해서, 변화가 적은 애니메이션은 크기가 최대 절반으로 줄어듭니다.
- MP4(H.264). WebCodecs와 `mp4-muxer`를 사용합니다. 영상을 입력으로 쓰면 원본 오디오도 함께 담습니다(AAC, 안 되면 Opus).
- 투명도 유지: 소스의 투명 영역을 1-bit 알파로 남깁니다(PNG / WebP / GIF / SVG).
- 클립보드 복사
- 일괄 처리: 여러 이미지를 한 번에 처리해 ZIP으로 받습니다.

**작업 흐름**
- 알고리즘 갤러리(`G`): 현재 화면 중심을 실제 픽셀 크기 그대로 잘라 36개 알고리즘을 한눈에 비교하고,
  클릭해서 바로 적용합니다.
- 드래프트 미리보기: 슬라이더를 드래그하는 동안 렌더가 느리면(45ms 초과) 1/2–1/4 해상도로 그리고,
  손을 떼면 전체 해상도로 다시 렌더합니다. 패턴 크기는 보정되어 화면상 크기가 유지됩니다.
- 내장 프리셋 15종과 사용자 프리셋(저장·삭제, JSON 공유·가져오기). 레트로 프리셋은 sRGB 방식,
  사진 느낌 프리셋은 감마 보정 방식으로 미리 맞춰져 있습니다.
- 프로젝트 파일(`.backbrush`, `⌘S`): 설정과 키프레임에 원본 이미지·영상까지 담아 저장하고 다시 엽니다.
- 슬라이더 값을 클릭하면 그 자리에서 숫자를 입력할 수 있습니다.
- 실행 취소 / 다시 실행. 설정은 자동으로 저장됩니다.
- 원본과 결과를 나눠 보는 비교 슬라이더, 줌과 팬
- 드래그 앤 드롭과 붙여넣기로 이미지·영상·프리셋 JSON·프로젝트 파일을 열 수 있습니다.

## 단축키

| 키 | 동작 |
| --- | --- |
| `Space` | 재생 / 일시정지 |
| `⌘Z` / `⇧⌘Z` | 실행 취소 / 다시 실행 |
| `⌘O` / `⌘S` / `⌘E` | 파일 열기 / 프로젝트 저장 / 내보내기 |
| `B` | 비교 모드 |
| `F` / `1` / `2` / `+` / `-` | 화면 맞춤 / 100% / 200% / 확대 / 축소 |
| `[` / `]` | 픽셀 크기 − / + |
| `,` / `.` | 이전 / 다음 알고리즘 |
| `G` | 알고리즘 갤러리 |
| `R` | 무작위 룩(Surprise) |

## 개발

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 엔진 유닛 테스트 (vitest)
npm run e2e        # 브라우저 E2E 테스트 (Playwright, 설치된 Google Chrome 사용)
npm run build      # 타입체크 + 프로덕션 빌드 → dist/
```

E2E 테스트는 프로덕션 빌드를 띄워 놓고 실제 Chrome으로 아래 항목을 검증합니다.
- 샘플 렌더링
- PNG / SVG / GIF 내보내기와 SVG–PNG 픽셀 일치
- 영상 입력에서 오디오가 포함된 MP4 내보내기
- 갤러리, 키프레임, 프로젝트 저장·열기, 투명도, 프리셋 대화상자, 값 직접 입력

## CI와 배포

- `.github/workflows/ci.yml`: PR과 `main` push마다 타입체크, 유닛 테스트, 빌드, E2E를 실행합니다.
- `.github/workflows/deploy.yml`: `main`에 머지되면 GitHub Pages로 자동 배포합니다.

## 샘플 이미지

기본 샘플(`src/assets/sample.jpg`)은 외부 사진이 아니라 `scripts/render-sample.mjs`로 직접 렌더한
3D 장면이라 저작권 문제가 없습니다. 해 질 녘 조각 정원을 순수 JS 레이마처로 그립니다(소프트 섀도, AO,
반사, 안개, ACES 톤매핑). 디더링이 잘 드러나도록 넓은 하늘 그라디언트, 강한 하이라이트, 깊은 그림자,
원근이 있는 체커 바닥을 넣었습니다. 다시 렌더하려면 `npm run render:sample`을 실행하세요(ffmpeg 필요).

## 구조

```
src/
  engine/          순수 처리 로직. DOM 의존성이 없어 워커와 테스트에서 그대로 실행됩니다.
    adjust.ts        톤·색 보정
    palette.ts       팔레트, Quantizer(최근접 색 캐시), k-means 추출, 파서
    thresholds.ts    Bayer / 클러스터 / 블루노이즈 행렬, 패턴 함수
    diffusion.ts     에러 디퓨전 커널, Riemersma
    dither.ts        알고리즘 레지스트리와 디스패치, CMYK 하프톤
    ascii.ts         ASCII / 글리프 디더링, 내장 비트맵 폰트
    effects.ts       이펙트 스택
    keyframes.ts     키프레임 트랙: 보간, 경로 읽기·쓰기
    settings.ts      설정 스키마, 검증, 애니메이션 모션
    pipeline.ts      키프레임 → 보정 → 디더 → (업스케일) → 이펙트 → 알파
    frame.ts         업스케일, 배경 합성
    svg.ts           벡터 내보내기(직사각형 병합)
    gif.ts           프레임 차분 GIF 인코더
  worker/          렌더 워커
  app/             UI(뷰어, 사이드바, 타임라인, 갤러리, 대화상자, 내보내기, 프로젝트, 프리셋, 저장소)
tests/             엔진 유닛 테스트 (vitest)
e2e/               브라우저 E2E 테스트 (Playwright)
scripts/           샘플 이미지 렌더러
```

알고리즘이나 이펙트를 추가하려면 `ALGORITHMS` 또는 `EFFECTS`에 파라미터 정의(`ParamDef[]`)와 함께
항목을 추가하면 됩니다. UI 컨트롤은 정의에서 자동으로 생성됩니다.
