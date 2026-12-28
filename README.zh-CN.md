<p align="center">
  <img src="docs/hero-banner.svg" alt="PDFNexus 横幅" width="100%" />
</p>

<p align="center">
  <strong>在 Obsidian 内阅读、高亮、批注、框选截图 PDF，并与笔记建立真正的双向链接。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="#工作流程">工作流程</a> ·
  <a href="#界面概览">界面概览</a> ·
  <a href="#详细使用指南">使用指南</a> ·
  <a href="#设置项说明">设置说明</a> ·
  <a href="#安装方式">安装方式</a>
</p>

<p align="center">
  <img alt="Obsidian" src="https://img.shields.io/badge/Obsidian-1.5.0%2B-7c3aed?style=flat-square&logo=obsidian&logoColor=white" />
  <img alt="Platform" src="https://img.shields.io/badge/平台-桌面端%20%26%20移动端-2ea043?style=flat-square" />
  <img alt="Engine" src="https://img.shields.io/badge/引擎-内置%20PDF.js-3b7a9e?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/协议-MIT-64748b?style=flat-square" />
</p>

---

## 为什么做 PDFNexus？

**PDFNexus** 直接复用 Obsidian 内置的 `loadPdfJs()` 引擎与公开 API（零 Node/Electron 依赖，构建体积仅约 60KB），把 **PDF 阅读、划词高亮、下划线、批注、框选截图、关联笔记属性、双向精准跳转与多选批量操作** 整合在一个清爽的视图中，同时原生兼容 Obsidian 的 **属性面板、反向链接、关系图谱与独立新窗口（Popout Window）**。

---

## 工作流程

<p align="center">
  <img src="docs/workflow-overview.svg" alt="PDFNexus 工作流程" width="100%" />
</p>

```mermaid
flowchart LR
    A["仓库中的 PDF"] --> B["PDFNexus 阅读器"]
    B --> C["高亮 / 下划线 / 批注 / 框选截图 PNG"]
    C --> D{"是否开启 Auto-sync?"}
    D -- "开启" --> E["关联 Markdown 笔记"]
    D -- "关闭" --> F["暂存为 Unsynced"]
    F -->|"单条 Sync / 多选批量同步"| E
    E -->|"related pdf: [[file.pdf]]"| A
    E -->|"[[file.pdf#page=N]] / obsidian://pdf-nexus?..."| B
    B -->|"点击 ↗ 跳回笔记 ^pnx-xxxxxxxx"| E
```

---

## 界面概览

<p align="center">
  <img src="docs/ui-guide.svg" alt="PDFNexus 界面导览" width="100%" />
</p>

| 编号 | 区域 | 功能说明 |
| :---: | :--- | :--- |
| **1** | **无接缝高亮** | 同一条高亮的所有行矩形放在同一个独立透明组里统一合成，行间重叠处不会出现深色横线，白底论文与深色背景 PDF 都清晰耐看。 |
| **2** | **标注操作弹窗** | 紧贴被点击的标记弹出（独立新窗口中同样跟随当前窗口）。支持改色、编辑批注、跳回笔记、同步/更新、复制深链与删除。 |
| **3** | **紧凑悬浮搜索** | `Cmd/Ctrl+F` 在 PDF 阅读区右上角弹出 340px 毛玻璃搜索卡片，不占整行宽度；直接在 PDF 页面高亮所有匹配项（当前项橙色），并平滑滚动居中。 |
| **4** | **框选截图区域** | 切换到裁剪工具后拖动框选图表或公式，自动以 2.5× 清晰度保存为 PNG 并以 `![[...png]]` 嵌入笔记。 |

---

## 详细使用指南

### 1. 打开 PDF

支持多种入口打开任意 `.pdf` 文件：

- **左侧功能栏（Ribbon）**：点击 PDFNexus 图标，模糊搜索选择仓库中的 PDF。
- **文件管理器右键**：右键任意 `.pdf` 文件 → **Open in PDFNexus**。
- **已关联笔记右键**：右键含 `related pdf` 属性的 `.md` 笔记 → **Open source PDF in PDFNexus**。
- **命令面板**（`Cmd/Ctrl+P`）：
  - `Open PDF in PDFNexus`：选择并打开 PDF
  - `Open current PDF in PDFNexus`：把当前正在查看的 PDF 切到 PDFNexus
  - `Create linked note for current PDF`：为当前 PDF 新建关联笔记
  - `Link existing note to current PDF`：将已有笔记关联到当前 PDF
- **自动打开（可选）**：可在设置中开启 **Open PDF files in PDFNexus automatically**（默认关闭）。工具栏右侧的 `↗` 按钮可随时跳回 Obsidian 原生 PDF 阅读器。

### 2. 阅读、缩放与搜索

- **连续滚动懒加载**：使用 `IntersectionObserver` 按需渲染，大体积论文也流畅。
- **离屏双缓冲与防乱码**：
  - 每页先在离屏 Canvas 上完成绘制再原子替换，避免缩放/滚动闪白。
  - 全局启用 **`disableFontFace: true`** 直接用 Canvas 矢量路径绘制内嵌字体，彻底解决多 PDF 并开时的字体冲突乱码（如英文论文串入其他中文 PDF 字形）以及独立窗口正文空白问题。
- **缩放**：点击 `-` / `+` 缩放，或直接点击百分比按钮（如 `125%`）一键 **自适应宽度**。
- **搜索（`Cmd/Ctrl+F`）**：
  - 实时在全部页面搜索并在卡片内用黄色底标记关键词。
  - 按 `Enter` / `Shift+Enter` 或点击 `⌃` / `⌄` 切换匹配项，自动确保目标页已渲染并滚动到屏幕中央。
  - 按 `Esc` 或点击 `×` 关闭搜索并清空页面高亮。

### 3. 高亮、下划线、批注与框选截图

- **Select（默认选择工具）**：正常划词选择文字，整段选区正上方自动出现悬浮工具条（不遮挡正文），提供 5 种扁平纯色圆点、下划线、带批注高亮和复制。
- **Highlight / Underline 工具**：按当前激活的颜色，划选松手即刻生成高亮或下划线。
- **Area / Crop 截图工具**：拖动框选图表、公式或区域，自动生成 2.5× 高清 PNG 保存到资源目录（默认 `PDFNexus Assets/`）。
- **独立新窗口（Popout Window）**：将 PDFNexus 标签页拖到独立新窗口后，插件会自动检测 `ownerDocument` 变化并重绑渲染环境、选区、拖拽截图、搜索高亮与弹出菜单，所有浮层都会准确出现在当前窗口中。

### 4. 创建与关联笔记

在右侧边栏的 **Linked notes** 区域：

- **新建关联笔记**（`file-plus` 图标）：输入标题与文件夹（接入 Obsidian 原生 `AbstractInputSuggest` 文件夹自动补全）。新建的笔记**正文完全留空**，只写入 frontmatter 属性：

  ```yaml
  ---
  related pdf: "[[References/paper.pdf]]"
  ---
  ```

- **关联已有笔记**（`link-2` 图标）：选择仓库内任意 `.md` 笔记，自动写入或追加 `related pdf` 双向链接属性。
- **一对多支持**：同一份 PDF 可以关联多篇笔记，点击任意一行（居中圆点指示）切换当前同步目标笔记，点击右侧 `↗` 在分栏中打开该笔记。

### 5. 同步内容与双向跳转

每条同步到笔记的标注都会写成标准的 Obsidian Callout，并附带唯一块 ID：

```markdown
> [!quote]+ Highlight · Yellow · p.3
> PDF 中划选的原文内容...
>
> **Note:** 你的批注内容（可选）
>
> [[References/paper.pdf#page=3|p.3]] · [↗ PDFNexus](obsidian://pdf-nexus?vault=MyVault&file=References%2Fpaper.pdf&page=3&ann=a1b2c3d4) ^pnx-a1b2c3d4
```

框选截图则自动嵌入 PNG：

```markdown
> [!example]+ Image excerpt · p.5
> ![[PDFNexus Assets/paper-p5-e5f6g7h8.png]]
>
> [[References/paper.pdf#page=5|p.5]] · [↗ PDFNexus](obsidian://pdf-nexus?vault=MyVault&file=References%2Fpaper.pdf&page=5&ann=e5f6g7h8) ^pnx-e5f6g7h8
```

- **笔记 → PDF**：
  - 点击 **`↗ PDFNexus`**：自动打开该 PDF（已有标签页则直接复用），跳转到对应页并柔和闪烁定位到该条标记。
  - 点击 **`[[...#page=N|p.N]]`**：原生 Obsidian 链接，可在关系图谱、反向链接以及无插件环境下正常使用。
- **PDF → 笔记**：
  - 点击侧边栏已同步卡片右下角的 **`↗`** 或标记弹窗中的 **`Jump to note`**，直接打开对应笔记并定位到 `^pnx-xxxxxxxx` 段落。
- **自动同步与手动同步**：
  - 工具栏右侧可一键切换 **`Auto-sync`**（自动同步）与 **`Manual sync`**（仅暂存）。
  - 未同步的条目会显示 **`Unsynced`** 状态徽章与 **`Sync`** 胶囊按钮，点击即可同步到当前目标笔记。
  - 通过卡片 **`…` 菜单 → `Sync to chosen note…`**（或标记弹窗中的 **`Choose note…`**），可以把未同步或已同步的标注手动同步到仓库中的**任意笔记**（若尚未关联会自动补写 `related pdf` 属性）。
  - 修改批注或颜色后，点击 **`Update`**（`refresh-cw`）即可原位更新笔记中对应的 Callout 块，不影响笔记其他内容。

### 6. 多选与批量操作

- 默认浏览态**不显示复选框**，保持界面清爽；点击筛选栏右侧的 **多选切换按钮**（`list-checks` 图标）后才进入多选模式并显示复选框。
- 也支持直接按住 **`Cmd/Ctrl` + 点击** 或 **`Shift` + 点击** 快速进入多选（`Shift` 支持连续范围连选）。
- 进入多选后，点击卡片任意位置即可勾选，顶部批量操作栏支持：
  - **Select all / Clear / Done**（也可按 `Esc` 退出）
  - **Sync**：批量同步到当前目标笔记
  - **选择其他笔记**：批量同步到任意指定笔记（自动补写 `related pdf` 属性）
  - **批量改色**：5 个纯色圆点一键统一修改颜色
  - **批量复制跳转链接**：输出 Markdown 列表格式
  - **批量删除**：弹窗二次确认，仅删除 PDFNexus 内部记录，不删已写入笔记的内容

---

## 设置项说明

| 设置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| Frontmatter property name | `related pdf` | 写入关联笔记的属性名（如需无括号 Dataview 查询可改为 `related_pdf`）。 |
| Default note folder | *（PDF 所在文件夹）* | 新建关联笔记的默认目录，支持输入文件夹名自动补全。 |
| Annotations section heading | *（留空）* | 可选：同步标注时插入到该标题下方；留空则直接追加到笔记末尾。 |
| Image excerpts folder | `PDFNexus Assets` | 框选截图 PNG 的保存目录，支持输入文件夹名自动补全。 |
| Include native PDF page link | `开启` | 同时写入原生 `[[file.pdf#page=N|p.N]]` 链接与 PDFNexus 深度链接。 |
| Auto-sync new annotations | `开启` | 新增标注时自动追加到当前选中的关联笔记。 |
| Open linked notes in split pane | `开启` | 在 PDF 右侧分栏打开关联笔记，不覆盖当前标签页。 |
| Open PDF files in PDFNexus automatically | `关闭` | 打开 PDF 时是否自动切换到 PDFNexus。 |
| Default highlight color | `Yellow` | 默认高亮/下划线颜色。 |
| Default zoom | `1.25` | 首次打开 PDF 时的默认缩放比例。 |
| Show sidebar by default | `开启` | 打开 PDFNexus 时默认展开右侧栏。 |

---

## 数据存储与删除行为

- 所有标注记录与阅读进度保存在插件目录的 `data.json` 中。
- **重命名 / 移动** PDF 或关联笔记时，插件通过 `vault.on("rename")` 自动同步路径，标注不会丢失。
- **删除 PDF 时**：`data.json` 中该 PDF 的内部标注记录会被移除；但**已同步到 Markdown 笔记中的 Callout、批注、`related pdf` 属性以及 `PDFNexus Assets/` 中的截图 PNG 均会完整保留**，不会破坏笔记内容。
- **删除关联 `.md` 笔记时**：只会移除标注里的 `noteLinks` 引用项，PDF 上的标注不受影响。

---

## 安装方式

### 手动安装

1. 将本仓库中的 `main.js`、`manifest.json` 和 `styles.css` 复制到 `<你的仓库>/.obsidian/plugins/pdf-nexus/`。
2. 在 Obsidian 中重载并打开 **设置 → 第三方插件**，启用 **PDFNexus**。

> **提交社区插件说明**：Obsidian 要求本地插件目录名与 `manifest.json` 中的小写 `id` 保持一致（`pdf-nexus`）。

## 本地开发

```bash
npm install
npm run build
npm run lint
```

## 开源协议

MIT
