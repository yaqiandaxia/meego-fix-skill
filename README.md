# MeegoFix

在已有的 Codex 或 Qoder 会话里处理飞书项目（Meego）缺陷。你指定应用或缺陷 ID，MeegoFix 读取详情和评论。当前会话负责修改代码、运行测试，遇到业务疑问时可在原缺陷下追问，等提报人回复后继续。

**只想查缺陷？** 安装 Meego CLI 并配置 `.env` 即可。查询命令不修改代码，也不会发评论。需要在当前项目中修复缺陷时，再[安装 Agent 技能](#安装-agent-技能)。

## 安装 Meego CLI

本仓库提供的命令名为 `meego`，使用 Node.js 内置模块，无需运行 `npm install`。请先安装 [Node.js](https://nodejs.org/)（建议 22.22 或更高版本）和 [Git](https://git-scm.com/downloads)。安装目录需要长期保留且可写，CLI 和技能都会使用这个目录。

### macOS

在终端执行以下命令。安装脚本会在 `~/.local/bin` 创建指向本仓库的 `meego` 链接。

```bash
node --version
git clone https://github.com/yaqiandaxia/meego-fix.git
cd meego-fix
node install.mjs cli
export PATH="$HOME/.local/bin:$PATH"
meego --help
```

如果新开终端后找不到 `meego`，将上面的 `export PATH` 一行加入 `~/.zshrc`，再执行 `source ~/.zshrc`。如已有同名命令，请先用 `command -v meego` 核对路径，安装脚本不会覆盖其他安装。

### Windows

在 PowerShell 中执行以下命令。仓库自带 `meego.cmd`，可直接调用。

```powershell
node --version
git clone https://github.com/yaqiandaxia/meego-fix.git
Set-Location meego-fix
.\meego.cmd --help
```

如需从其他目录调用，可将当前仓库的完整路径加入用户环境变量 `Path`，重新打开终端后运行 `meego --help`。只在仓库内使用时，将下文的 `meego` 替换为 `.\meego.cmd` 即可。

两个系统都可以在仓库根目录直接运行 `node meego.mjs --help`。看到包含 `bug list`、`bug get` 等命令的 JSON，说明 CLI 可以启动。下一步配置飞书项目访问权限。

## 配置飞书项目

准备飞书项目插件的凭证、当前用户和空间信息。插件需要能读取用户、空间字段、缺陷和评论。要自动追问，还需要创建评论的权限。

在仓库根目录复制 [.env.example](.env.example) 为 `.env`。已有配置时请保留原文件。

**macOS**

```bash
cp -n .env.example .env
chmod 600 .env
```

**Windows PowerShell**

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

使用文本编辑器以 UTF-8 填写以下六项。

| 变量 | 填写内容 |
| --- | --- |
| `MEEGO_PLUGIN_ID` | 飞书项目插件 ID |
| `MEEGO_PLUGIN_SECRET` | 与插件 ID 配套的密钥 |
| `MEEGO_USER_KEY` | 当前登录账号的飞书项目用户 Key，见[获取 MEEGO_USER_KEY](#获取-meego_user_key) |
| `MEEGO_PROJECT_KEY` | 目标空间的 Project Key |
| `MEEGO_USER_NAME` | 上述用户在飞书项目中的姓名，用于核对身份 |
| `MEEGO_PROJECT_SLUG` | 空间短名，例如空间地址为 `https://project.feishu.cn/demo/overview` 时填写 `demo` |

工具从安装目录读取 `.env`。请勿提交或分享该文件、认领凭证和 `data/` 目录。

### 获取 MEEGO_USER_KEY

1. 登录[飞书项目](https://project.feishu.cn/)，单击页面左下角的个人头像，打开个人菜单。
2. 在弹出菜单顶部，找到姓名旁边的**大头像，双击该头像**即可复制当前账号的 User Key。
3. 打开安装目录中的 `.env`，将复制的值粘贴到 `MEEGO_USER_KEY=` 后面。将 `MEEGO_USER_NAME` 填为同一账号在飞书项目中显示的姓名，保存文件。

### 首次只读验证

```bash
meego bug list --mine --unresolved
```

成功时返回 JSON 数组。`[]` 表示当前没有符合条件的记录。可运行 `meego bug list --all` 核对自己的历史缺陷，或在仓库根目录运行 `node --test` 执行无需凭证的离线测试。

默认只查 **BUG责任人** 为配置用户、状态为新建、处理中或重打开的缺陷，排除冻结和归档记录。`--all` 包含已关闭等历史状态，仍限定本人。

> **空间兼容性**　不同空间的自定义字段可能使用不同的 Key。当前版本会校验“BUG责任人”“提报人”“应用”等字段及状态定义。若出现“空间字段已变化”或“状态定义变化”，先检查空间配置，再对照 [api.mjs](api.mjs) 核对该空间的字段映射。只更换凭证不一定能适配其他空间。

## 常用查询

下面的应用名和 ID 仅作示例。应用名精确匹配，同时传入应用和 ID 时取交集。

```bash
meego bug list --app "订单中心"
meego bug list --ids "123,456"
meego bug get 123
meego bug comments 123
meego bug pending-replies --app "订单中心"
```

## 安装 Agent 技能

在仓库根目录按需选择一条命令。安装脚本会把 [meego-bug 技能](SKILL.md) 链接到对应客户端的技能目录，两个客户端可共享同一份本地记录。

| 使用方式 | 安装命令 |
| --- | --- |
| 仅 Codex | `node install.mjs codex` |
| 仅 Qoder | `node install.mjs qoder` |
| 两者都用 | `node install.mjs codex qoder` |

在要修改的业务项目里手工打开会话。若客户端尚未发现技能，可在该会话中直接指定本仓库的 `SKILL.md` 路径。

**按应用持续检查**

> 使用 meego-bug 技能，每 5 分钟在当前会话检查应用“订单中心”中 BUG 责任人为我的未解决缺陷。描述清晰就修改当前项目并运行测试。信息不足时，在缺陷里评论追问，提报人回复后继续。不要新建会话、提交代码或推送。

**只处理指定缺陷**

> 使用 meego-bug 技能，只处理缺陷 123 和 456。每 10 分钟在本会话检查一次，允许评论追问。两条都完成后停止定时任务。

定时执行依赖客户端能否唤醒原会话。安装 CLI 或技能不会创建定时任务，也不会启动独立 Agent。若客户端不支持原会话调度，可在同一会话里手工发起下一轮检查。

## 认领、追问与完成

只处理 `ready`（待处理）或 `replied`（提报人已回复）的记录。用 `claim` 认领后，将响应中的 `token` 作为下表的 `TOKEN`。认领有效期为一小时。根据进度选择后续操作，无需依次运行全部命令。

| 命令 | 作用 |
| --- | --- |
| `meego bug claim 123` | 认领并返回最新详情、评论、凭证和到期时间 |
| `meego bug renew 123 --token TOKEN` | 续期一小时 |
| `meego bug comment 123 --token TOKEN --content "点击保存后出现了什么提示？"` | **以配置账号发送真实评论**，回读后等待回复 |
| `meego bug release 123 --token TOKEN` | 释放认领，保留已有工作 |
| `meego bug done 123 --token TOKEN` | 仅标记本地完成，不改变飞书项目中的缺陷状态 |

### 如何避免重复处理

- 每条缺陷使用独立 JSON 文件，按空间和用户隔离。文件锁保护单次写入，认领凭证协调同一安装目录下的多个会话。多台电脑或多份安装之间不共享认领记录。
- `claimed` 表示正在处理，`waiting` 表示等待回复。工具用“【AI缺陷澄清】”标识识别已发问题，可从原评论恢复等待状态。提报人为空时取创建人。只有提问之后的提报人新文字回复才会触发续办。
- `review` 表示需要核对。若发送超时或评论被删除，先用 `meego bug get 123` 查看实际评论，避免重复发送。
- `done` 是本地完成记录，`skipped` 表示当前不可处理。请保留 `data/` 目录。缺陷重打开后可进入新一轮处理。
