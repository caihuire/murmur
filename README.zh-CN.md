<p align="center"><a href="README.md">English</a> | <a href="README.zh-TW.md">繁體中文</a> | <b>简体中文</b></p>

# 椋鸟飞（Murmur）— 随音乐起舞的椋鸟群飞可视化

一款轻量的 Windows 桌面叠加层应用，基于 **Tauri v2**、**Rust**、**TypeScript** 和原生 **WebGL2** 开发，根据系统播放的声音实时渲染 3D 椋鸟群飞（murmuration）。

![场景模式“暮色苇塘”主题，显示画面信息和场景控制栏](assets/screenshots/stage-hud-zh-CN.jpg)

## 截图

### 场景模式：主题

<table>
  <tr>
    <td><img src="assets/screenshots/stage-dusk-marsh.jpg" alt="暮色苇塘主题"></td>
    <td><img src="assets/screenshots/stage-twilight-lake.jpg" alt="薄暮湖光主题"></td>
    <td><img src="assets/screenshots/stage-golden-estuary.jpg" alt="金色河口主题"></td>
  </tr>
  <tr>
    <td align="center"><i>暮色苇塘</i></td>
    <td align="center"><i>薄暮湖光</i></td>
    <td align="center"><i>金色河口</i></td>
  </tr>
</table>

“随缘”主题会在每次进入场景时，随机组合天空、地景和光线，呈现一幅新景。

### 视觉模式

<table>
  <tr>
    <td><img src="assets/screenshots/overlay-starlings.jpg" alt="桌面叠加层中的椋鸟视觉模式"></td>
    <td><img src="assets/screenshots/overlay-luminous.jpg" alt="桌面叠加层中的流光视觉模式"></td>
    <td><img src="assets/screenshots/stage-luminous.jpg" alt="场景模式中的流光视觉模式（薄暮湖光主题）"></td>
  </tr>
  <tr>
    <td align="center"><b>椋鸟</b>（深色），桌面叠加层</td>
    <td align="center"><b>流光</b>，桌面叠加层</td>
    <td align="center">场景中的<b>流光</b></td>
  </tr>
</table>

在“**桌面**”和“**置顶**”显示层级下，叠加层是透明的。上面的截图使用纯色背景；在你的电脑上，鸟群会飞过你自己的壁纸和窗口。

### 设置与画面信息

<table>
  <tr>
    <td width="260"><img src="assets/screenshots/settings-zh-CN.png" alt="设置面板" width="260"></td>
    <td>
      <b>设置面板</b>可从系统托盘打开，会显示正在采集的音频设备以及全部选项：视觉模式、鸟群色调、不透明度、鸟群上限、鸟儿大小、音乐灵敏度、静默时的行为、显示层级、显示器、场景主题、鼠标互动、画面信息和语言。<br><br>
      可选的<b>画面信息</b>（见第一张截图）会显示当前的情绪、队形、鸟群数量、BPM、节拍、频段与情绪电平条，以及鸟群参数。在场景模式中，将鼠标移到屏幕底边即会出现<b>场景控制栏</b>，可切换主题、暂停、切换视觉模式、打开设置或退出场景。
    </td>
  </tr>
</table>

## 功能特性

- **系统音频采集与分析（Rust／WASAPI Loopback）**
  - 通过 Windows WASAPI loopback 直接采集系统播放的声音，无需虚拟声卡或麦克风。
  - 实时 FFT 频段（`bass`、`mid`、`high`）、平滑能量、对数频谱起音检测、连续律动包络，以及带迟滞的梳状滤波 BPM 跟踪。
  - 滚动式音乐情绪分析（`arousal` 能量与 `valence` 明亮度），并自动检测静默。
- **3D Boids 群集模拟与 7 种随情绪变化的队形（TypeScript／WebGL2）**
  - 基于空间哈希加速的 3D boids 模拟，鸟群数量可在 300–12,000 只之间调整（默认 6,000）。可选的“随乐起伏”（默认开启）会将该数值作为上限，根据音乐情绪让飞行中的鸟儿数量在上限的约 28% 到全数之间变化。
  - 根据频谱、情绪和乐句，在 7 种 3D 引导队形之间平滑切换：
    - *回旋漂流*、*八字飘带*、*俯掠波澜*、*螺旋升腾*、*圆环缭绕*、*双生漩涡*、*三簇群聚*。
  - 两种视觉模式（`starlings` 椋鸟，可选深色／浅色；或 `luminous` 流光），可调节不透明度、灵敏度和静默时的行为（`fade` 渐隐或 `glide` 盘旋）。
- **场景模式：全屏水天景致**
  - 可从透明的桌面叠加层无缝切换为不透明的全屏**场景**窗口，采用优化后的多通道原生 **WebGL2** 渲染管线：
    1. 半分辨率的平面**鸟群倒影**渲染目标（始终使用轻量精简版实例化椋鸟网格）。
    2. **大气天空与 3 层远景**：以四分之一分辨率、30 Hz 更新的云层与地平线薄雾 FBO，在 60 Hz 下实时合成随音乐起伏的夕照底光、太阳 Mie 光晕／丁达尔光束或繁星与新月；搭配预先烘焙的 `2048×1` 1D 远景高度查找表（嶙峋山脊、阔叶／针叶林与近岸沙洲），仅渲染地平线以上的天空带 FBO 并通过硬件 blit 复制到屏幕。
    3. **倒影水面**：单通道解析式多层风纹梯度与平静如镜的水域，直接采样天空 FBO 倒映云层、山峦、林线、繁星与新月；粼粼的日光／月光波纹、鸟群倒影，以及低飞鸟儿划出的同心水波（无水波时自动跳过循环）。
    4. 主体 3D 椋鸟群飞，带有细腻的暮色边缘光，并与水面保持安全距离。
    5. **3D 实例化前景植物**：弯曲摇曳的芦苇（仅绘制启用密度的实例数量）、逆光带夕照边缘光的香蒲穗，以及暮色中飘浮的微尘。
  - **4 种主题：** *暮色苇塘*、*薄暮湖光*、*金色河口* 和 *随缘*（每次进入场景随机生成；再按一次可换一幅新景）。
  - **场景控制：** 位于屏幕底边、毛玻璃质感的悬浮控制栏，以及键盘快捷键（`1`–`4` 切换主题／换景、`Space` 暂停、`Esc`／`F11` 退出场景）。
- **原生 Windows 叠加层集成**
  - 支持 3 种显示层级：**桌面**（透明、可点击穿透，位于窗口之下）、**置顶**（透明、可点击穿透，位于窗口之上）和**场景**（不透明的全屏景致，并出现在任务栏和 Alt-Tab 中）。
  - 支持多显示器切换，不受 Windows DWM Aero Peek 淡出影响；桌面和场景模式均支持全屏遮挡或最小化时自动暂停，并带有系统托盘菜单、悬浮设置面板，以及可选的实时画面信息，显示情绪、BPM 和队形参数（在场景模式中位于控制栏正上方）。
- **多语言：English、繁體中文（台湾）、简体中文（中国大陆）**
  - 默认跟随 Windows 显示语言（**自动**），也可在 **设置 → 语言** 中自行选择。更改会立即应用到设置面板、场景控制栏、画面信息、系统托盘菜单和窗口标题。
  - 中文版的应用名称为 **椋鳥飛／椋鸟飞**，并采用两岸各自的惯用词（例如 設定／设置、全螢幕／全屏），而非简单的繁简转换。

## 本地化

所有界面文字都存放在三个扁平的 UTF-8（无 BOM）JSON 字符串表中，由前端和 Rust 系统托盘菜单共用：

```text
src/locales/en.json      # 英文（键名的基准）
src/locales/zh-TW.json   # 繁体中文（台湾）
src/locales/zh-CN.json   # 简体中文（中国大陆）
```

- **修改措辞：** 直接修改对应 JSON 文件中的值。前端通过 `src/shared/i18n.ts` 读取；Rust 则用 `include_str!` 内嵌同一组文件（`src-tauri/src/i18n`），因此修改后需要重新构建应用。
- **新增字符串：** 在**全部三个**文件中添加该键，然后在 TypeScript 中使用 `t('key')`、在 HTML 中使用 `data-i18n="key"`（或 `data-i18n-title`／`data-i18n-aria-label`），或在 Rust 中使用 `i18n::t(locale, "key")`。占位符使用 `{name}` 格式，例如 `"Listening ({device})"`。
- **语言检测：** `get_system_locale` 命令会映射 Windows 显示语言：`zh-TW`、`zh-HK`、`zh-MO` 以及所有 `zh-Hant-*` 使用繁体中文；其他中文使用简体中文；其余语言一律使用英文。已保存的 `language` 设置（`auto` | `en` | `zh-TW` | `zh-CN`）优先于检测结果。
- **字体：** `<html lang>` 会设为 `zh-Hant-TW`／`zh-Hans-CN`，以选用 Microsoft JhengHei UI 或 Microsoft YaHei UI，使字形符合各地区的规范写法。
- **文档：** 本文档另有 [`README.md`](README.md)（英文）和 [`README.zh-TW.md`](README.zh-TW.md)（繁体中文）版本，各自附有该语言的界面截图（`assets/screenshots/*-{en,zh-TW,zh-CN}.*`）。修改文档时，请同步更新三个版本。
- **防护机制：** 如果语言文件含有 BOM 或无效的 UTF-8、缺少键，或占位符不一致，测试就会失败；`.editorconfig` 确保编辑器以 UTF-8 保存。来自 Windows 的音频错误详情会原样显示（不翻译）。

## 技术栈

- **桌面／后端：** Rust、Tauri v2、`windows`（WASAPI、Win32、DWM）、`rustfft`、`sys-locale`
- **前端／渲染：** TypeScript、原生 WebGL2、Vite
- **测试：** Vitest、`cargo test`

## 环境要求

- Windows 10／11
- [Node.js](https://nodejs.org/)（v18 及以上）
- [Rust](https://www.rust-lang.org/tools/install)（stable 工具链）以及 Visual Studio C++ 生成工具（Tauri 在 Windows 上的必需组件）

## 快速开始

```bash
# 安装前端依赖
npm install

# 以开发模式运行 Tauri 桌面应用
npm run tauri dev

# 或直接在浏览器中预览场景模式（不含 Tauri 和音频）
npm run dev
# 然后打开 http://localhost:1420/?stage=1
```

### 构建正式版

```bash
npm run tauri build
```

### 提交时自动更新版本号

应用版本从 `1.0.0` 开始。`pre-commit` 钩子会更新 `src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`package.json` 和 `package-lock.json` 中的版本号。修订号（patch）从 0 递增到 99 后，会进位到次版本号（minor）：`1.0.99` 之后是 `1.1.0`。到 `1.99.99` 时会停止，必须有意识地修改主版本号（major）。如果已明确暂存（stage）了版本号的修改（包括最初的 `1.0.0` 提交），则保持原样。版本号各部分均为十进制，且不补前导零。

当前工作目录已使用 `.githooks`。在新的 checkout 中，请运行 `git config core.hooksPath .githooks` 启用受版本控制的钩子。这也会启用已有的 `post-commit` 钩子，它会重新构建正式版可执行文件并推送分支。如果手动修改了版本文件，请在提交前先暂存；`pre-commit` 钩子不会替你暂存这些文件中其他未暂存的修改。

### 运行测试

```bash
# 前端模拟、渲染和本地化测试
npm test

# Rust 音频分析、后端和本地化测试
cargo test --manifest-path src-tauri/Cargo.toml
```

## 项目结构

```text
├── src/
│   ├── overlay/
│   │   ├── render/
│   │   │   ├── stage/       # 场景云层／天空／水面 FBO、1D 远景 LUT、主题、3D 芦苇与水波
│   │   │   ├── gl.ts        # 精简原生 WebGL2 数学、着色器与 FBO 辅助模块
│   │   │   ├── renderer.ts  # 原生 WebGL2 实例化鸟群渲染器
│   │   │   └── shaders.ts   # 椋鸟振翅、水面裁剪与流光着色器
│   │   ├── sim/             # 3D boids 鸟群、空间哈希、7 种队形吸引子
│   │   ├── hud.ts           # 可选的实时音频与鸟群画面信息
│   │   ├── stageControls.ts # 场景底部悬浮控制栏与键盘快捷键
│   │   └── main.ts          # 叠加层入口
│   ├── locales/             # 界面字符串表：en、zh-TW、zh-CN（与 Rust 共用）
│   ├── settings/            # 系统托盘悬浮设置面板界面
│   └── shared/              # 共用的 TypeScript 类型、默认值与 i18n 辅助函数
└── src-tauri/
    └── src/
        ├── audio/       # WASAPI loopback 采集与 FFT／BPM／情绪分析
        ├── config/      # 持久化的用户设置
        ├── i18n/        # 系统语言检测与系统托盘／窗口标题翻译
        ├── tray/        # 系统托盘图标与菜单
        └── window/      # Win32／DWM 透明可点击穿透叠加层
```

## 许可证

[MIT](LICENSE)
