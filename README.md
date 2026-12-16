# MeegoFix

在你手工打开的项目会话里，让 Coding Agent 处理分给你的飞书项目缺陷。描述清晰时，Agent 在当前仓库修复并测试。业务信息不足时，经授权在原缺陷下追问，等提报人回复后再继续。

MeegoFix 由 [工作流技能](SKILL.md) 和[本地状态脚本](scripts/state.mjs) 组成。登录、查询、评论和附件下载直接使用[官方 Meegle CLI](https://github.com/larksuite/meegle-cli/blob/main/README.zh-CN.md)。无需插件密钥、手工复制 User Key、SQLite 或独立后台服务。

## 安装

### 1. 安装官方 Meegle CLI

准备 Git、Node.js（建议 22.22 或更高版本）和 npm。以下命令适用于 macOS 终端和 Windows PowerShell。官方命令名为 **`meegle`**，末尾有 `le`。

```sh
npm install -g @lark-project/meegle@latest
meegle version
meegle auth login --host project.feishu.cn
meegle auth status
meegle user me
```

根据提示完成浏览器授权。如果当前终端不能打开浏览器，改用设备授权，按提示在手机或浏览器中确认并等待终端返回成功。

```sh
meegle auth login --host project.feishu.cn --device-code
```

确认 `authenticated` 为 `true`，并核对实际账号。官方 CLI 默认可能上报失败命令的诊断信息，设置环境变量 `MEEGLE_TELEMETRY=disabled` 可在本次环境关闭，详见[官方说明](https://github.com/larksuite/meegle-cli#failed-command-diagnostics)。以上示例使用飞书项目中国站，其他部署请使用对应域名。不要把验证码、访问令牌或登录配置发给 Agent。只需要普通查询时，到这里就能使用官方命令。

### 2. 安装 MeegoFix 技能

```sh
git clone https://github.com/yaqiandaxia/meego-fix-skill.git
cd meego-fix-skill
node install.mjs codex qoder
```

只用其中一个客户端时，最后一行改成 `node install.mjs codex` 或 `node install.mjs qoder`。无需在项目内执行 npm install。脚本为所选客户端创建指向本目录的技能链接，Windows 使用目录联接。保留这个可写目录，同一电脑上的多个会话应共用它。若已存在指向别处的同名技能，先检查原链接，脚本不会覆盖。

### 3. 先做只读检查

在业务项目里手工打开一个会话，发送下面这段话，替换空间和应用名称。

> 使用 meego-bug 技能，在“示例空间”查询应用为“订单中心”、BUG 责任人为我、未解决的缺陷。只展示 ID、标题和状态，不认领、不发评论、不改代码。

如果客户端未发现技能，直接提供本目录的 SKILL.md 路径。若查询结果异常，检查 `meegle auth status`、空间、工作项类型和自定义字段权限。个人待办、经办人和 BUG 责任人可能对应不同的记录。

## 哪些说法会触发技能

客户端根据你的说法和会话上下文选择技能。可以直接说出要做的事，无需背固定口令。若未自动选中，在 Codex 中输入 `$meego-bug 查询我的未解决缺陷`，也可以说“使用 meego-bug 技能”。

| 你可以这样说 | 预期行为 |
| --- | --- |
| 看看我的 Bug，还有哪些待修复？ | 查询个人缺陷清单。来源不明确时先确认平台 |
| 列出 Meego 里订单中心分给我的未解决缺陷 | 按应用和 BUG 责任人只读筛选 |
| 帮我看看这条缺陷 `https://project.feishu.cn/demo/issue/detail/123` | 只读取链接指向的缺陷。单独发送缺陷链接也默认只读 |
| 检查 Meegle 上提报人有没有回复我的追问 | 查看回复，不自动发评论或改代码 |
| 继续处理刚才那条缺陷，按提报人的回复修复并测试 | 沿用当前会话已确认的范围和权限续办 |
| 自动修复我在飞书项目里负责的订单中心 Bug | 执行一轮修复和测试，不创建定时任务 |
| 每 5 分钟查一次我的 Meego 缺陷，只报告新增项 | 在宿主支持时定时查询，不改代码 |

“修复这个 Bug”如果只附了本地报错或代码，仍按普通排障处理。要在原缺陷下发评论，请明确授权，例如“信息不足时允许评论追问”。

## 在当前会话自动修复

**持续处理一个应用**

> 使用 meego-bug 技能，每 5 分钟在本会话检查“示例空间”中应用为“订单中心”、BUG 责任人为我的未解决缺陷。描述清晰就修改当前项目并运行测试。缺少业务信息时在原缺陷下发评论，等提报人回复后继续。不要创建新会话，不提交、不推送。

**处理固定 ID**

> 使用 meego-bug 技能，只处理“示例空间”的缺陷 123 和 456。每 10 分钟检查一次，允许评论追问。全部完成后停止定时检查。

定时任务由宿主绑定到当前会话。安装技能不会启动轮询。宿主不支持原会话定时唤醒时，只在当前会话手工执行单轮。修复和测试由当前 Agent 执行，完成记录只写本机，不自动流转缺陷状态。

## 工作流程

| 操作 | 执行方 |
| --- | --- |
| 校验登录身份、解析空间和实际字段 | 官方 `meegle user me`、`project search`、`workitem meta-fields` |
| 筛选责任人和应用，读取详情 | 官方 `meegle workitem query`、`workitem get` |
| 读取讨论和必要的截图 | 官方 `meegle comment list`、`attachment +download` |
| 判断能否修复，修改当前项目并验证 | 用户打开的 Coding Agent 会话 |
| 认领、续期、准备提问、记录本地完成 | `node scripts/state.mjs` |
| 经授权发表澄清问题 | 官方 `meegle comment add` |

本地脚本读取官方命令导出的 JSON，不访问网络。它会按缺陷 ID 核对 MQL 查询、详情和评论，使用 MQL 中的用户 Key 判断责任人及提报人。具体字段和调用顺序见 [SKILL.md](SKILL.md)。脚本依赖 Agent 每次重新读取完整数据，不能独立确认远端身份、权限或状态。

- **范围**　默认只处理当前登录账号负责的新建、处理中、重打开缺陷，排除冻结、删除及归档项。应用和 ID 同时指定时取交集。字段定义有歧义时暂停。
- **认领**　按空间、账号和缺陷 ID 隔离，每次认领有效一小时，可续期。文件锁只协调同一安装目录，不跨电脑。
- **追问**　仅在获得授权后发送。脚本先生成唯一标记，Agent 发出评论后回读。发送结果不明时进入 `review`，先人工核对，不自动重发。
- **续办**　只接受提问后提报人新增的文字回复，提报人为空时使用创建人。接口提供回复关系时排除无关讨论串。重打开进入新一轮。
- **数据**　`data/` 保存本地状态摘要。等待状态可依据原评论恢复，本地完成记录需要保留文件。请勿提交运行数据、令牌或附件。

## 从旧版迁移

1. 保留旧目录和 `data/` 备份，先安装并验证官方 `meegle`。同一空间和账号须沿用原始 Project Key、User Key，勿用显示名称代替。
2. 在原仓库更新后复用原技能链接。换目录时确认条目指向新目录，并迁移本地状态。升级前结束进行中的认领。旧的 `meego bug ...` 和 `node install.mjs cli` 已停用。
3. 新版不读取 `.env`，不要把旧文件复制到新目录。旧命令的链接只在确认指向旧版时移除。旧版源码可从 [94c37f5](https://github.com/yaqiandaxia/meego-fix-skill/tree/94c37f54b7b9f20bab27e41c81de52ff7a13e3e4) 取回。
4. 使用 `node --test` 运行离线测试。测试不登录飞书项目，不会发送评论。
