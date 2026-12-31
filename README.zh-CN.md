<p align="center">
  <img src="docs/hero-banner.svg" alt="PDFNexus 横幅" width="100%" />
</p>

<p align="center">
  <strong>在 Obsidian 内一站式完成 PDF 阅读、标注、截图、双向笔记联动与标注回写导出。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="#核心亮点">核心亮点</a> ·
  <a href="#界面概览">界面概览</a> ·
  <a href="#功能与使用">功能与使用</a> ·
  <a href="#设置项说明">设置说明</a> ·
  <a href="#安装方式">安装方式</a>
</p>

<p align="center">
  <img alt="Obsidian" src="https://img.shields.io/badge/Obsidian-1.5.0%2B-7c3aed?style=flat-square&logo=obsidian&logoColor=white" />
  <img alt="Platform" src="https://img.shields.io/badge/平台-桌面端%20%26%20移动端-2ea043?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/协议-MIT-64748b?style=flat-square" />
</p>

---

## 核心亮点

- **Obsidian 原生一体化阅读与标注**：直接支持 PDF 连续阅读、全文搜索、5 色高亮与下划线、批注、高清区域截图，并完整兼容桌面端、移动端与独立新窗口（Popout Window）。
- **真正的笔记双向联动**：通过标准 Frontmatter 属性（`related pdf`）、原生页码链接与块 ID 关联 PDF 与笔记，无缝接入 Obsidian 的**属性面板、反向链接、关系图谱与 Dataview / Bases**。
- **灵活同步与批量管理**：随时切换自动同步或手动暂存；一份 PDF 可关联多篇笔记，也可将标注同步到库中任意笔记；支持多选批量同步、改色、复制链接与删除。
- **同步状态实时感知**：在 Markdown 笔记中删掉某条已同步的 Callout 后，PDF 侧对应标注会自动变回**未同步（Unsynced）**，状态始终与笔记一致。
- **抗重命名的分片存储**：标注按 PDF 独立分片保存并以文档指纹关联，即使在 Obsidian 外部重命名或移动 PDF，重新打开或点击旧链接仍可自动找回标注并精准跳转。
- **导出标注回写到 PDF**：一键将高亮、下划线、区域框与批注写入标准 PDF 标注（支持另存副本或覆盖原文件），方便在 macOS 预览、Adobe Acrobat、Zotero 等软件中查看与分享。
- **灵活的截图附件目录**：框选截图支持 6 种保存位置——默认存于当前 PDF 所在文件夹下的 `assets/` 目录，也可随关联笔记存放、集中存放或跟随 Obsidian 默认附件设置。

---

## 工作流程

<p align="center">
  <img src="docs/workflow-overview.svg" alt="PDFNexus 工作流程" width="100%" />
</p>

---

## 界面概览

<p align="center">
  <img src="docs/ui-guide.svg" alt="PDFNexus 界面导览" width="100%" />
</p>

| 编号 | 区域 | 功能说明 |
| :---: | :--- | :--- |
| **1** | **高亮与标注** | 支持 5 种颜色高亮或下划线；点击任意标记即可查看详情或跳回关联笔记。 |
| **2** | **快捷操作弹窗** | 紧贴被点击的标注弹出，快速改色、编辑批注、跳回笔记、同步/更新、复制深链或删除。 |
| **3** | **PDF 内全文搜索** | 按 `Cmd/Ctrl+F` 全文检索，页面实时高亮匹配项，点击结果片段即可定位。 |
| **4** | **区域框选截图** | 拖动框选图表、表格或公式，自动保存为高清 PNG 并以 `![[...png]]` 嵌入笔记。 |
| **5** | **导出标注到 PDF** | 将标注回写为标准 PDF 标注，支持另存带标注副本或覆盖原 PDF，方便跨软件查看。 |

---

## 功能与使用

### 1. 打开与阅读 PDF

支持多种方式打开仓库中的 PDF：
- **左侧功能栏（Ribbon）**：点击 PDFNexus 图标快速搜索打开。
- **文件列表右键**：右键 `.pdf` 文件 → **Open in PDFNexus**；右键已关联的 `.md` 笔记 → **Open source PDF in PDFNexus**。
- **命令面板**（`Cmd/Ctrl+P`）：`Open PDF in PDFNexus`、`Open current PDF in PDFNexus`、`Create linked note for current PDF`、`Link existing note to current PDF`、`Export annotations to PDF`。
- **自动接管（可选）**：在设置中开启 **Open PDF files in PDFNexus automatically** 即可默认用 PDFNexus 打开 PDF，工具栏右侧 `↗` 可随时切回 Obsidian 原生阅读器。

支持连续滚动、缩放与自适应宽度（点击缩放百分比）、全文搜索（`Cmd/Ctrl+F`）以及独立新窗口阅读。

### 2. 高亮、批注与框选截图

- **选择工具（默认）**：划选正文后自动弹出悬浮工具条，一键高亮、下划线、带批注高亮或复制文本。
- **高亮 / 下划线工具**：按当前选定颜色划选即刻生成标记。
- **区域截图工具**：框选任意图表、公式或区域，自动生成高清 PNG 并可同步嵌入笔记。

### 3. 关联笔记与双向同步

在右侧边栏 **Linked notes** 区域：
- **新建关联笔记**（`file-plus`）：自动创建正文留空、仅含关联属性的笔记：

  ```yaml
  ---
  related pdf: "[[References/paper.pdf]]"
  ---
  ```

- **关联已有笔记**（`link-2`）：选择仓库中任意 Markdown 笔记建立关联。支持一篇 PDF 关联多篇笔记，点击切换当前同步目标或分栏打开。

同步后以标准 Obsidian Callout 写入笔记：

```markdown
> [!quote]+ Highlight · Yellow · p.3
> PDF 中划选的原文内容...
>
> **Note:** 你的批注内容（可选）
>
> [[References/paper.pdf#page=3|p.3]] · [↗ PDFNexus](obsidian://pdf-nexus?...) ^pnx-a1b2c3d4
```

```markdown
> [!example]+ Image excerpt · p.5
> ![[assets/paper-p5-e5f6g7h8.png]]
>
> [[References/paper.pdf#page=5|p.5]] · [↗ PDFNexus](obsidian://pdf-nexus?...) ^pnx-e5f6g7h8
```

- **笔记 → PDF**：点击 `↗ PDFNexus` 直接跳转到对应页码并定位该条标注（PDF 重命名或移动后仍可找回）；原生 `[[...#page=N|p.N]]` 链接脱离插件也依然可用。
- **PDF → 笔记**：点击已同步卡片的 `↗` 或弹窗中的 **Jump to note**，直接定位到笔记中对应的 Callout 块。
- **自动同步与手动同步**：工具栏可一键切换 **Auto-sync / Manual sync**；未同步条目可单条同步、发送到任意笔记，或在修改批注/颜色后原位更新。
- **同步状态自动更新**：在笔记中删除某条已同步的 Callout 后，PDF 侧该标注会自动恢复为 **Unsynced** 状态。

### 4. 多选与批量操作

点击筛选栏（`All / Text / Images / Unsynced`）右侧的多选按钮，或直接用 `Cmd/Ctrl + 点击`、`Shift + 点击` 选中多条标注，即可批量**同步、发送到指定笔记、改色、复制跳转链接或删除**。

### 5. 导出标注回写到 PDF

点击工具栏右侧的**下载图标**、通过命令面板运行 `Export annotations to PDF`，或在文件列表中右键已有标注的 PDF：
- **另存为带标注副本（推荐）**：在原 PDF 同目录生成 `<文件名> (annotated).pdf`，不改动原文件。
- **覆盖原 PDF**：直接回写到原 PDF，重复导出不会产生重复叠层，且保留其他 PDF 软件创建的标注。
- 导出的高亮、下划线、区域框与中文/多语言批注可在 macOS 预览、Adobe Acrobat、Zotero、Chrome 及 Obsidian 原生阅读器中正常查看。

---

## 设置项说明

| 设置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| Frontmatter property name | `related pdf` | 写入关联笔记的 Frontmatter 属性名。 |
| Default note folder | *（PDF 所在文件夹）* | 新建关联笔记的默认目录。 |
| Annotations section heading | *（留空）* | 可选：同步标注时插入到该标题下方；留空则追加到文末。 |
| Image excerpts location | `Subfolder under current PDF's folder` | 截图保存位置：当前 PDF 文件夹、当前 PDF 子文件夹、关联笔记文件夹、关联笔记子文件夹、指定目录或跟随 Obsidian 附件设置。 |
| Attachment subfolder name | `assets` | 子文件夹模式下的目录名，支持多级路径（如 `assets/images`）。 |
| Image excerpts folder | `PDFNexus Assets` | 选择「指定目录」模式时的保存路径。 |
| Include native PDF page link | `开启` | 同步时附带原生 `[[file.pdf#page=N|p.N]]` 链接。 |
| Auto-sync new annotations | `开启` | 新增标注时自动同步到当前关联笔记。 |
| Open linked notes in split pane | `开启` | 在 PDF 旁分栏打开关联笔记。 |
| Open PDF files in PDFNexus automatically | `关闭` | 打开 PDF 时默认使用 PDFNexus。 |
| Default highlight color | `Yellow` | 默认高亮/下划线颜色。 |
| Default zoom | `1.25` | 首次打开 PDF 的默认缩放比例。 |
| Show sidebar by default | `开启` | 打开 PDFNexus 时默认展开右侧边栏。 |
| Delete annotations when PDF is deleted | `关闭` | 删除 PDF 时自动移除对应的标注分片文件；默认关闭，以便在仓库外移动或恢复 PDF 时仍可通过文档指纹找回标注。 |
| Clean up orphaned annotation files | *（操作）* | 扫描原 PDF 已不存在的孤立标注文件（会先通过文档指纹自动重新关联已移动的 PDF），确认后一键清理；也可通过命令面板运行 `Clean up orphaned annotation files`。 |

---

## 数据与安全

- **默认不修改原 PDF**：除非你主动选择「覆盖原 PDF」导出，否则原 PDF 文件始终保持只读、不被改写。
- **按 PDF 分片存储**：全局配置保存在 `data.json`，每篇 PDF 的标注各自存放在插件目录的 `annotations/` 独立文件中，读写轻量、对云同步友好。
- **重命名与删除安全**：重命名或移动 PDF 时通过文档指纹保留标注；删除 PDF 或在 PDFNexus 中删除标注，均不会删除你已同步到 Markdown 笔记中的内容和截图文件。

---

## 安装方式

1. 从最新的 [GitHub Releases](https://github.com/libinpang/PDFNexus/releases) 下载 `main.js`、`manifest.json` 和 `styles.css`。
2. 放入 `<你的仓库>/.obsidian/plugins/pdf-nexus/`。
3. 重载 Obsidian，在 **设置 → 第三方插件** 中启用 **PDFNexus**。

## 本地开发

```bash
npm install
npm run check
npm run build
```

## 开源协议

MIT
