<p align="center"><a href="README.md">English</a> | <b>繁體中文</b> | <a href="README.zh-CN.md">简体中文</a></p>

# 椋鳥飛（Murmur）— 隨音樂起舞的椋鳥群飛視覺化

一款輕量的 Windows 桌面疊加層應用程式，以 **Tauri v2**、**Rust**、**TypeScript** 與原生 **WebGL2** 打造，依據系統播放的聲音，即時繪製 3D 椋鳥群飛（murmuration）。

![場景模式「暮色葦塘」主題，顯示畫面資訊與場景控制列](assets/screenshots/stage-hud-zh-TW.jpg)

## 截圖

### 場景模式：主題

<table>
  <tr>
    <td><img src="assets/screenshots/stage-dusk-marsh.jpg" alt="暮色葦塘主題"></td>
    <td><img src="assets/screenshots/stage-twilight-lake.jpg" alt="薄暮湖光主題"></td>
    <td><img src="assets/screenshots/stage-golden-estuary.jpg" alt="金色河口主題"></td>
  </tr>
  <tr>
    <td align="center"><i>暮色葦塘</i></td>
    <td align="center"><i>薄暮湖光</i></td>
    <td align="center"><i>金色河口</i></td>
  </tr>
</table>

「隨緣」主題會在每次進入場景時，隨機組合天空、地景與光線，呈現一幅新景。

### 視覺模式

<table>
  <tr>
    <td><img src="assets/screenshots/overlay-starlings.jpg" alt="桌面疊加層中的椋鳥視覺模式"></td>
    <td><img src="assets/screenshots/overlay-luminous.jpg" alt="桌面疊加層中的流光視覺模式"></td>
    <td><img src="assets/screenshots/stage-luminous.jpg" alt="場景模式中的流光視覺模式（薄暮湖光主題）"></td>
  </tr>
  <tr>
    <td align="center"><b>椋鳥</b>（深色），桌面疊加層</td>
    <td align="center"><b>流光</b>，桌面疊加層</td>
    <td align="center">場景中的<b>流光</b></td>
  </tr>
</table>

在「**桌面**」與「**置頂**」顯示層級下，疊加層是透明的。上面的截圖以純色背景呈現；在你的電腦上，鳥群會飛越你自己的桌布與視窗。

### 設定與畫面資訊

<table>
  <tr>
    <td width="260"><img src="assets/screenshots/settings-zh-TW.png" alt="設定面板" width="260"></td>
    <td>
      <b>設定面板</b>可從系統匣開啟，會顯示正在擷取的音訊裝置與所有選項：視覺模式、鳥群色調、不透明度、鳥群上限、鳥兒大小、音樂靈敏度、靜默時的行為、顯示層級、顯示器、場景主題、游標互動、畫面資訊與語言。<br><br>
      選用的<b>畫面資訊</b>（見第一張截圖）會顯示目前的情緒、隊形、鳥群數量、BPM、節拍、頻段與情緒量表，以及鳥群參數。在場景模式中，將游標移到畫面底緣即會出現<b>場景控制列</b>，可切換主題、暫停、切換視覺模式、開啟設定或離開場景。
    </td>
  </tr>
</table>

## 功能特色

- **系統音訊擷取與分析（Rust／WASAPI Loopback）**
  - 透過 Windows WASAPI loopback 直接擷取系統播放的聲音，不需要虛擬音訊線或麥克風。
  - 即時 FFT 頻段（`bass`、`mid`、`high`）、平滑化能量、對數頻譜起音偵測、連續律動包絡，以及具遲滯的梳狀濾波 BPM 追蹤。
  - 滾動式音樂情緒分析（`arousal` 能量與 `valence` 明亮度），並自動偵測靜默。
- **3D Boids 群集模擬與 7 種隨情緒變化的隊形（TypeScript／WebGL2）**
  - 以空間雜湊加速的 3D boids 模擬，鳥群數量可在 300–12,000 隻之間調整（預設 6,000）。可選的「隨樂起伏」（預設開啟）會將此數值作為上限，依音樂情緒讓飛行中的鳥兒數量在上限的約 28% 到全數之間變化。
  - 依頻譜、情緒與樂句，在 7 種 3D 引導隊形間平滑切換：
    - *迴旋漂流*、*八字飄帶*、*俯掠波瀾*、*螺旋升騰*、*圓環繚繞*、*雙生漩渦*、*三簇群聚*。
  - 兩種視覺模式（`starlings` 椋鳥，可選深色／淺色；或 `luminous` 流光），可調整不透明度、靈敏度與靜默時的行為（`fade` 漸隱或 `glide` 盤旋）。
- **場景模式：全螢幕水天景致**
  - 可從透明的桌面疊加層無縫切換為不透明的全螢幕**場景**視窗，採用最佳化的多通道原生 **WebGL2** 繪製流程：
    1. 半解析度的平面**鳥群倒影**繪製目標（一律採用輕量精簡版實例化椋鳥網格）。
    2. **大氣天空與 3 層遠景**：以四分之一解析度、30 Hz 更新的雲層與地平線薄霧 FBO，在 60 Hz 下即時合成隨音樂起伏的夕照底光、太陽 Mie 光暈／曙暮光或滿天星斗與新月；搭配預先烘焙的 `2048×1` 1D 遠景高度查找表（嶙峋山脊、闊葉／針葉林與近岸沙洲），僅繪製地平線以上的天空帶 FBO 並以硬體 blit 複製至畫面。
    3. **倒影水面**：單通道解析式多層風紋梯度與平靜如鏡的水域，直接取樣天空 FBO 倒映雲層、山巒、林線、星辰與新月；粼粼的日光／月光波紋、鳥群倒影，以及低飛鳥兒劃出的同心水波（無水波時自動略過迴圈）。
    4. 主體 3D 椋鳥群飛，帶有細緻的暮色邊緣光，並與水面保持安全距離。
    5. **3D 實例化前景植物**：彎曲搖曳的蘆葦（僅繪製啟用密度的實例數量）、逆光帶夕照邊緣光的香蒲穗，以及暮色中飄浮的微塵。
  - **4 種主題：** *暮色葦塘*、*薄暮湖光*、*金色河口* 與 *隨緣*（每次進入場景隨機生成；再按一次可換一幅新景）。
  - **場景控制：** 位於畫面底緣、毛玻璃質感的浮動控制列，以及鍵盤快捷鍵（`1`–`4` 切換主題／換景、`Space` 暫停、`Esc`／`F11` 離開場景）。
- **原生 Windows 疊加層整合**
  - 支援 3 種顯示層級：**桌面**（透明、可點穿，位於視窗之下）、**置頂**（透明、可點穿，位於視窗之上）與**場景**（不透明的全螢幕景致，並出現在工作列與 Alt-Tab 中）。
  - 支援多顯示器切換，不受 Windows DWM Aero Peek 淡出影響；桌面與場景模式皆支援全螢幕覆蓋或最小化時自動暫停，並附有系統匣選單、浮動設定面板，以及可選的即時畫面資訊，顯示情緒、BPM 與隊形參數（在場景模式中位於控制列正上方）。
- **多國語言：English、繁體中文（台灣）、简体中文（中國大陸）**
  - 預設跟隨 Windows 顯示語言（**自動**），也可在 **設定 → 語言** 中自行選擇。變更會立即套用到設定面板、場景控制列、畫面資訊、系統匣選單與視窗標題。
  - 中文版的應用程式名稱為 **椋鳥飛／椋鸟飞**，並採用兩岸各自的慣用詞（例如 設定／设置、全螢幕／全屏），而非單純的繁簡轉換。

## 在地化

所有介面文字都存放在三個扁平的 UTF-8（無 BOM）JSON 字串表中，由前端與 Rust 系統匣選單共用：

```text
src/locales/en.json      # 英文（鍵值的基準）
src/locales/zh-TW.json   # 繁體中文（台灣）
src/locales/zh-CN.json   # 簡體中文（中國大陸）
```

- **修改用詞：** 直接修改對應 JSON 檔中的值。前端透過 `src/shared/i18n.ts` 讀取；Rust 則以 `include_str!` 內嵌同一組檔案（`src-tauri/src/i18n`），因此修改後需重新建置應用程式。
- **新增字串：** 在**全部三個**檔案中加入該鍵，然後在 TypeScript 中使用 `t('key')`、在 HTML 中使用 `data-i18n="key"`（或 `data-i18n-title`／`data-i18n-aria-label`），或在 Rust 中使用 `i18n::t(locale, "key")`。預留位置使用 `{name}` 格式，例如 `"Listening ({device})"`。
- **語言偵測：** `get_system_locale` 指令會對應 Windows 顯示語言：`zh-TW`、`zh-HK`、`zh-MO` 以及任何 `zh-Hant-*` 會使用繁體中文；其他中文使用簡體中文；其餘語言一律使用英文。已儲存的 `language` 設定（`auto` | `en` | `zh-TW` | `zh-CN`）優先於偵測結果。
- **字型：** `<html lang>` 會設為 `zh-Hant-TW`／`zh-Hans-CN`，以選用 Microsoft JhengHei UI 或 Microsoft YaHei UI，讓字形符合各地區的標準寫法。
- **說明文件：** 本說明文件另有 [`README.md`](README.md)（英文）與 [`README.zh-CN.md`](README.zh-CN.md)（簡體中文）版本，各自附上該語言的介面截圖（`assets/screenshots/*-{en,zh-TW,zh-CN}.*`）。修改說明文件時，請同步更新三個版本。
- **防護機制：** 若語系檔含有 BOM 或無效的 UTF-8、缺少鍵值，或預留位置不一致，測試就會失敗；`.editorconfig` 確保編輯器以 UTF-8 儲存。來自 Windows 的音訊錯誤細節會原樣顯示（不翻譯）。

## 技術架構

- **桌面／後端：** Rust、Tauri v2、`windows`（WASAPI、Win32、DWM）、`rustfft`、`sys-locale`
- **前端／繪圖：** TypeScript、原生 WebGL2、Vite
- **測試：** Vitest、`cargo test`

## 系統需求

- Windows 10／11
- [Node.js](https://nodejs.org/)（v18 以上）
- [Rust](https://www.rust-lang.org/tools/install)（stable 工具鏈）以及 Visual Studio C++ 建置工具（Tauri 在 Windows 上的必要條件）

## 快速開始

```bash
# 安裝前端相依套件
npm install

# 以開發模式執行 Tauri 桌面應用程式
npm run tauri dev

# 或直接在瀏覽器中預覽場景模式（不含 Tauri 與音訊）
npm run dev
# 接著開啟 http://localhost:1420/?stage=1
```

### 建置正式版

```bash
npm run tauri build
```

### 提交時自動更新版本號

應用程式版本從 `1.0.0` 開始。`pre-commit` hook 會更新 `src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`package.json` 與 `package-lock.json` 中的版本號。修訂號（patch）從 0 遞增到 99 後，會進位到次版本號（minor）：`1.0.99` 之後是 `1.1.0`。到了 `1.99.99` 會停止，必須刻意變更主版本號（major）。若已明確暫存（stage）版本號的變更（包括最初的 `1.0.0` 提交），則會保留原樣。各版本號部分皆為十進位且不補前導零。

此工作目錄已使用 `.githooks`。在新的 checkout 中，請以 `git config core.hooksPath .githooks` 啟用受版本控制的 hooks。這也會啟用既有的 `post-commit` hook，它會重新建置正式版執行檔並推送分支。若手動修改了版本檔，請在提交前先暫存；`pre-commit` hook 不會替你暫存這些檔案中其他未暫存的修改。

### 執行測試

```bash
# 前端模擬、繪圖與在地化測試
npm test

# Rust 音訊分析、後端與在地化測試
cargo test --manifest-path src-tauri/Cargo.toml
```

## 專案結構

```text
├── src/
│   ├── overlay/
│   │   ├── render/
│   │   │   ├── stage/       # 場景雲層／天空／水面 FBO、1D 遠景 LUT、主題、3D 蘆葦與水波
│   │   │   ├── gl.ts        # 精簡原生 WebGL2 數學、著色器與 FBO 輔助模組
│   │   │   ├── renderer.ts  # 原生 WebGL2 實例化鳥群繪製器
│   │   │   └── shaders.ts   # 椋鳥振翅、水面裁切與流光著色器
│   │   ├── sim/             # 3D boids 鳥群、空間雜湊、7 種隊形吸引子
│   │   ├── hud.ts           # 可選的即時音訊與鳥群畫面資訊
│   │   ├── stageControls.ts # 場景底部浮動控制列與鍵盤快捷鍵
│   │   └── main.ts          # 疊加層進入點
│   ├── locales/             # 介面字串表：en、zh-TW、zh-CN（與 Rust 共用）
│   ├── settings/            # 系統匣浮動設定面板介面
│   └── shared/              # 共用的 TypeScript 型別、預設值與 i18n 輔助函式
└── src-tauri/
    └── src/
        ├── audio/       # WASAPI loopback 擷取與 FFT／BPM／情緒分析
        ├── config/      # 持久化的使用者設定
        ├── i18n/        # 系統語言偵測與系統匣／視窗標題翻譯
        ├── tray/        # 系統匣圖示與選單
        └── window/      # Win32／DWM 透明可點穿疊加層
```

## 授權條款

[MIT](LICENSE)
