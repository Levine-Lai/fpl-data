# Chosen 1

GitHub Pages 提供页面，Cloudflare Worker 提供账号和积分服务。D1 保存账号、官方快照和加密提交，Durable Object 的闹钟负责同步。打开 `/api/health` 会检查闹钟是否已启动。

## 开发

```sh
npm ci
npm test
npx wrangler d1 execute fpl-matchday-beta --local --file schema.sql
npm run backend
npm run dev
```

新增界面功能时，验收首次打开、直接刷新和切换联赛后的显示。后台刷新数据时保留可用内容，并核对迟到的响应只更新对应联赛和轮次。

部署联赛成员管理前，现有数据库需执行 `migrate-league-removal.sql`。移出成员时，已截止的提交保留，尚未截止的提交退出联赛计分。

用户用自选账号和非空密码注册，注册账号不设名额。每轮按截止前至少保存一个有效选择的账号结算。生产构建使用 `VITE_API_BASE=https://fpl-matchday-api.pages.dev`。`dist/` 发布到 GitHub Pages 的 `/fpl-matchday/` 子目录。API 入口通过 `npx wrangler pages deploy --cwd api-entry --branch main` 发布，使用服务绑定转发到原 Worker 和数据库。

升级旧数据库时先应用 `migrate-open-rounds.sql`。现有数据库部署账号后台前需执行 `migrate-account-deletion.sql`，再通过 Wrangler Secret 配置管理员账号 ID `ADMIN_USER_ID`。后台位于 `?admin=1`。删除账号后会撤销会话并保留已经提交的选人和计分记录。

已部署的数据库通过 `migrate-pick-count.sql` 增加提交数量字段。后台按轮显示账号及已选球员数量。公布赛果前，数量由玩家浏览器随加密提交报告。旧提交由玩家重新打开该轮时补报，赛果公布后以解密校验后的名单核对数量。

通过 `migrate-game-rules.sql` 为旧数据库加入规则文案表。管理员在后台保存的规则即时用于公开规则页。计分行为由服务端计分代码定义。

现有数据库部署改名功能前需执行 `migrate-username-keys.sql` 和 `migrate-credential-context.sql`。改名保留已登录账号的密钥。旧账号下次登录后由浏览器迁移到随机凭据参数，并重新保护原有阵容密钥。

运行 `python scripts/sync-portraits.py` 可根据当前 FPL 球员 API 刷新透明头像包和队徽，需要 Pillow。随后运行 `node scripts/pack-crests.mjs`，将队徽合成一张预加载的 WebP。无官方头像的球员显示站内透明占位图。生产站点只会持久缓存带内容版本标识的图片资源。

## 轮次与计分

- FPL 的 `bootstrap-static` 提供截止时间、球员库和持有率，`fixtures` 提供比赛，`event/{id}/live` 和 `element-summary/{id}` 提供计分和首发信息。队徽使用英超资源。截止时保留此前最近一次成功同步的官方快照，来自官方数据更新时间为准。
- 服务端约每分钟读取 FPL 快照，前台在比赛期间每 15 秒检查一次新分数。Result 和 Standing 显示临时分及 FPL 快照时间。官方确认数据后锁定当轮分数。
- 每场最多选一名球员。同轮双赛按场分别选择。漏选的场次计 0 分且不参与分摊。比赛移出本轮即撤销该场得分。Standing 按单轮显示排名。
- 每场独选者获得自己所选球员的得分。每名被撞选的球员，其正分或负分均由当场所有独选者平分。撞选者得 0 分。没有独选者时全场计 0 分。替补登场的原始分数乘 1.5。每人每场加总后最高计 20 分，单轮和累计排名均使用封顶后的精确分数。
- 截止时间取 FPL 轮次。遇到官方提前截止，以新时间为准。收到了封存后若官方把截止推迟，仍须沿用先前的截止时间，避免旧名单可解密之后继续收选人。

## 选人保密

- 新开轮次以截止后的第一个 drand Quicknet 信标时隙封存。已有提交的轮次保留原封存时隙。截止且信标可用后，Result 先公布名单，分数随 FPL 数据更新。
- 浏览器从密码分别派生登录凭据与私有加密密钥。服务端接收独立的登录凭据与加密草稿。用同一账号登录另一台设备时，浏览器可以解密并继续编辑。升级前已保存的名单若没有加密草稿，需在原设备重新保存一次以同步。
- 浏览器记住会话及本地草稿密钥，退出登录时清除。服务端会话有效期为 90 天，使用时续期。
- 未确认的选人按账号、联赛和轮次暂存在当前浏览器。只有点击保存才提交当前场次。
- 开发者改发网页代码或篡改本地客户端属于另一层权限。严格测试时由组员认领同一个已核验的发布版本；也可在独立环境中运行固定版本。数据库访问权限本身无法提前解密。
