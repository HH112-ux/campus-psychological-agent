# 上线执行 Runbook（心屿小程序）

> 定位：把「上线要准备什么」变成「按什么顺序做、每步怎么验收、失败怎么退」。
> 适用对象：项目负责人、后端运维、小程序开发、校方对接人。
> 依据：[miniprogram-go-live-checklist.md](miniprogram-go-live-checklist.md)（准备项盘点）、[prod-deploy-drill-2026-11-10.md](prod-deploy-drill-2026-11-10.md)（本机编排演练）、[code-review-2026-11-11.md](code-review-2026-11-11.md) 与 [code-review-round2-2026-11-11.md](code-review-round2-2026-11-11.md)（两轮全量审查）。
> 时间均为**经验值**，用于排期沟通，不是承诺；备案、类目资质等外部流程以主管机构实际时效为准。

## 0. 怎么用这份文档

### 0.1 与上线清单的关系

- **上线清单负责「盘点」**：需要哪些账号、资质、配置、代码改动，当前是什么状态。
- **本 runbook 负责「顺序」**：先做什么、后做什么、每步的验收判据和失败处置。
- 两份文档冲突时：**执行顺序、命令、验收判据以本 runbook 为准**；账号清单与材料明细以清单为准。
- 清单中已过时、需按本文修正的点：
  1. 清单 C1-① 写的是修改 `miniprogram/app.js:7` 的 `apiBase`。当前 `app.js` 只做 `apiBase: config.apiBase`，真实配置入口是 [miniprogram/config.js](../miniprogram/config.js) 的 `API_BASE.trial` / `API_BASE.release`，见本文阶段 5。
  2. 清单 B5 写订阅消息「需改代码」。当前 `miniprogram/app.js` 已有 `subscribeTemplateId` 字段、后端已有 `WX_SUBSCRIBE_TEMPLATE_ID`，属于**填值并保持一致**，不是改代码。
  3. 清单 C3 的校心理咨询中心电话仍是占位值 `0757-23456789`（[crisis_data.py](../backend/app/services/crisis_data.py)）。启动校验只检查格式，不检查是否真实，必须按阶段 0 人工替换。
  4. 清单六的密钥轮换只写了原则。完整可执行步骤以 [encryption-key-rotation-runbook.md](encryption-key-rotation-runbook.md) 为准，顺序红线见本文阶段 4。
  5. 清单里 `docker exec xinyu-api ...` 仍可用，但本文统一用 `docker compose --profile prod exec api ...`，避免容器名变化后命令失效。

### 0.2 阻塞与并行的定义

- **[阻塞]**：未完成不得进入下一阶段；其中提审前的阻塞项未完成不得提交审核。
- **[可并行]**：可与标注阶段同时推进，但必须在对应 gate 前完成。
- 外部长周期项（主体认证、ICP 备案、类目资质）**第 0 天就要启动**，不要等代码或服务器就绪。

### 0.3 阶段总览

| 阶段 | 名称 | 性质 | 依赖 | 经验时长 |
|---|---|---|---|---|
| 0 | 校方决策与内容冻结 | 阻塞 | 无 | 1–2 周（校方流程） |
| 1 | 外部资质与备案 | 阻塞、长周期 | 无，第 0 天启动 | 认证 1–5 个工作日；ICP 1–3 周；类目数天至数周 |
| 2 | 服务器、域名与证书 | 可并行（证书依赖域名解析） | 域名可先注册，不等备案 | 服务器当天；证书当天 |
| 3 | 生产编排部署 | 阻塞 | 阶段 2 与全部凭据 | 0.5–1 天 |
| 4 | 数据库初始化与加密迁移 | 阻塞 | 阶段 3 的 Mongo 就绪 | 0.5–1 小时（含备份与验证） |
| 5 | 小程序侧配置 | 可并行（接口域名依赖备案） | 阶段 1 备案、阶段 3 域名 | 0.5 天 |
| 6 | 上线前验收 | 阻塞 | 阶段 3、4、5 | 1–2 天 |
| 7 | 提审与发布 | 阻塞（外部审核） | 阶段 6 | 审核 1–2 个工作日（经验值） |
| 8 | 上线后观察 | 发布后执行 | 阶段 7 | 首日 + 首周 |

## 1. 阶段 0：校方决策与内容冻结

**目标**：把不能靠代码解决、但会影响合规与危机响应的事情定下来，避免上线前返工。

**前置条件**：校心理中心、信息化部门、法务/合规对接人已确定。

**具体操作**

1. 确认数据留存与删除口径：默认 `ERASE_RECOVER_DAYS=30`（软删除后 30 天内可恢复，到期物理删除）。校方若要求不同天数，改配置并同步修改 [privacy-policy.md](privacy-policy.md)。
2. 替换校心理咨询中心真实电话：修改 [crisis_data.py](../backend/app/services/crisis_data.py) 中 `campus-center` 的 `phone`，不要在线上保留 `0757-23456789`。
3. 确定危机值班链路：主值班、备值班、负责人、响应时限，写入 [crisis-response-sop.md](crisis-response-sop.md) 的角色表。
4. 明确服务对象与年龄范围、是否需要监护人同意、是否向学校以外第三方共享数据。
5. 确认第三方数据处理清单：模型服务（智谱）、语音识别服务（如启用）、服务器与数据库位置，与隐私政策逐项对齐。

**验收判据**

- 部署后 `GET /api/v1/crisis/resources` 返回的校心理中心电话为真实号码。
- 值班表有姓名/角色/联系方式，且至少两人可接收告警。
- 留存天数、年龄范围、第三方清单与隐私政策文本一致。

**失败怎么办**：任一项未定，**不得进入阶段 5 及之后**。占位电话通过格式校验不等于可上线；宁可延期，不要带着假热线发布。

## 2. 阶段 1：外部资质与备案

**目标**：拿到小程序主体、域名与类目资质，满足微信审核与 mainland 部署的硬性前提。

**前置条件**：办学主体证照、法人信息、域名所有权、对公账户（部分认证需要）。

**具体操作**

1. **主体认证**：在微信公众平台完成小程序主体认证，确认 AppID 与主体一致（当前仓库配置为 `wx641b560961211693`，以实际后台为准）。
2. **域名与 ICP 备案**：注册域名，在服务器所在云厂商提交 ICP 备案；备案期间不要用未备案域名对 mainland 用户提供服务。
3. **类目资质**：按实际服务内容提交类目（心理咨询/校园服务相关），准备校方授权或合作证明；类目未通过前不要提审。
4. **隐私政策**：把 [privacy-policy.md](privacy-policy.md) 终稿挂到可公开访问的地址，并在小程序后台填写隐私保护指引。

**验收判据**

- 小程序后台显示主体已认证、类目已通过。
- 域名可查到 ICP 备案号，且备案主体与小程序主体关系可解释。
- 隐私政策 URL 可公开访问，内容与阶段 0 的口径一致。

**失败怎么办**：备案驳回按驳回原因补材料（常见为主体不一致、域名未实名、服务器非大陆）；类目驳回则补校方授权或调整服务描述。**不要**用境外服务器规避备案后直接面向 mainland 学生提供服务，涉及数据出境与合规风险，需单独评估。

## 3. 阶段 2：服务器、域名与证书

**目标**：准备好能跑 `prod` profile 的服务器、DNS 与可信 TLS 证书。

**前置条件**：云账号可用；域名已完成实名（备案可并行）。

**具体操作**

1. 服务器建议 2 核 4G 起、Ubuntu 22.04/24.04，安装 Docker Engine 与 Compose v2；确认 `docker compose version` 可用。
2. 安全组只开放 22（限制来源 IP）、80、443；MongoDB 与 API 端口不对外。
3. DNS 添加 A 记录指向服务器公网 IP，等待解析生效：`dig +short <域名>`。
4. 申请证书（以 certbot 为例）：

   ```bash
   sudo certbot certonly --standalone -d <域名>
   sudo install -m 644 /etc/letsencrypt/live/<域名>/fullchain.pem backend/nginx/certs/server.crt
   sudo install -m 600 /etc/letsencrypt/live/<域名>/privkey.pem backend/nginx/certs/server.key
   ```

   证书文件不入库（`.gitignore` 已覆盖 `backend/nginx/certs/`）。
5. 在 `backend/.env` 设置 `TLS_SERVER_NAME=<域名>`。

**验收判据**

- `dig +short <域名>` 返回服务器 IP。
- `openssl x509 -in backend/nginx/certs/server.crt -noout -dates` 显示未过期。
- 证书与私钥匹配：

  ```bash
  openssl x509 -noout -modulus -in backend/nginx/certs/server.crt | openssl md5
  openssl rsa  -noout -modulus -in backend/nginx/certs/server.key | openssl md5
  ```

  两行输出一致。

**失败怎么办**：Nginx 因证书缺失/不匹配启动失败时，先修证书路径、权限与域名，不要临时关闭 HTTPS。证书续期失败先查 80 端口与 DNS；续期后 `docker compose --profile prod exec nginx nginx -s reload`。

## 4. 阶段 3：生产编排部署

**目标**：用 `prod` profile 构建并拉起 Mongo、API、Nginx，配置全部来自环境变量。

**前置条件**：阶段 2 完成；微信、智谱、ASR、Mongo 凭据齐备；已确定 Redis 方案。

**具体操作**

1. 进入 `backend/`，从模板创建生产环境文件并收紧权限：

   ```bash
   cd backend
   cp .env.example .env
   chmod 600 .env
   ```

2. 逐项填写并自检（缺失或占位会在启动时 fail-fast）：

   - `ENV=prod`、`WX_MOCK_LOGIN=false`、`WX_CONTENT_CHECK_ENABLED=true`
   - `WX_APPID` / `WX_SECRET`
   - `JWT_SECRET`（≥32 字符随机值）
   - `DATA_ENCRYPTION_KEY`（base64url 32 字节；备份到离线密钥库）
   - `MONGODB_URI`，且账号密码与 `MONGO_ROOT_USERNAME` / `MONGO_ROOT_PASSWORD` 一致
   - `ZHIPU_API_KEY`
   - `ASR_PROVIDER=http` 及 `ASR_ENDPOINT` / `ASR_API_KEY`（启用语音时）
   - 校心理中心真实电话（阶段 0）
   - `TLS_SERVER_NAME=<域名>`
   - Redis：`SHARED_STATE_BACKEND=redis` + `REDIS_URL=redis://<host>:6379/0`

   > 当前 `docker-compose.yml` **没有 redis 服务**。生产建议使用云 Redis 或单独部署 Redis；在配置前，后端会退回进程内状态并打印警告，重启即丢失冷却状态，不满足清单第七节的生产口径。

3. 渲染并检查编排（不会启动容器）：

   ```bash
   docker compose --profile prod config
   ```

4. 构建镜像。若服务器访问 Docker Hub / PyPI 不稳定，先配置镜像源或私有 Registry；演练中出现过的拉取超时不要带到生产首次发布。

   ```bash
   docker compose --profile prod build
   ```

5. 只启动 Mongo，确认健康后再继续：

   ```bash
   docker compose --profile prod up -d mongo
   docker compose --profile prod ps
   docker compose --profile prod exec -T mongo sh -c \
     'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "db.adminCommand({ping:1}).ok"'
   ```

**验收判据**

- `docker compose --profile prod config` 无变量缺失报错。
- Mongo 容器状态为 `healthy`，ping 返回 `1`。
- 构建成功，`docker compose --profile prod images` 能看到本次 API 镜像。

**失败怎么办**：按报错分流——凭据缺失看启动日志的配置校验项；镜像拉取失败配镜像源；端口冲突改宿主机端口映射；证书问题回到阶段 2。修改 `.env` 后必须 `up -d --force-recreate`，`docker compose restart` 不会重新读取 `env_file`。

## 5. 阶段 4：数据库初始化与加密迁移

**目标**：建集合与索引、迁移历史明文、灌入危机词库，并在开流量前确认加密链路可用。

**前置条件**：阶段 3 的 Mongo 已 healthy；`.env` 已配置 `DATA_ENCRYPTION_KEY`；已有数据时先做备份。

**具体操作**

1. 已有数据库先备份（全新库也建议留一份基线）：

   ```bash
   docker compose --profile prod exec -T mongo sh -c \
     'mongodump --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db xinyu --archive' \
     > backup-before-init-$(date +%Y%m%d%H%M).archive
   ```

   `--db xinyu` 按 `MONGODB_DB` 实际值替换。

2. 建集合与索引（含 `users.openid` 唯一索引，B-9 的身份恢复依赖它）：

   ```bash
   docker compose --profile prod run --rm api python -m scripts.init_db
   ```

   预期输出 `[OK] 集合与索引已就绪`。

3. 先 dry-run 再执行加密迁移：

   ```bash
   docker compose --profile prod run --rm api python -m scripts.migrate_encrypt_sensitive_fields --dry-run
   docker compose --profile prod run --rm api python -m scripts.migrate_encrypt_sensitive_fields
   ```

   脚本只加密明文，已加密记录会跳过，可重复执行；失败会以非 0 退出，不能当成功继续。

4. 灌入危机词库与求助资源：

   ```bash
   docker compose --profile prod run --rm api python -m scripts.seed_crisis
   ```

5. 启动 API 与 Nginx：

   ```bash
   docker compose --profile prod up -d api nginx
   docker compose --profile prod ps
   ```

6. **密钥保管与轮换红线**：

   - 首次部署只有一把钥，`DATA_ENCRYPTION_KEY_PREVIOUS` 留空。
   - 以后任何轮换，顺序固定为：**先保持当前钥不变、把旧钥写入 `DATA_ENCRYPTION_KEY_PREVIOUS` 并重启验证；再把 `DATA_ENCRYPTION_KEY` 换成新钥、`DATA_ENCRYPTION_KEY_ID` 换成新版本号**。
   - 顺序反了（先切新钥、previous 仍为空）会让所有旧密文 `InvalidTag`，会话列表、会话详情、数据导出整页 500。完整步骤、全量重写与回退见 [encryption-key-rotation-runbook.md](encryption-key-rotation-runbook.md)。
   - 密钥丢失不可逆，必须离线双份保管，不进代码库、工单或聊天记录。

7. 确认清理调度配置：`DATA_PURGE_ENABLED=true`。首轮清理在进程启动约 1 小时后执行，首日验证见阶段 8。

**验收判据**

- `init_db` 输出 `[OK]`，`db.users.getIndexes()` 中存在 `openid` 唯一索引。
- 迁移脚本退出码为 0；日志中无 `[FAIL]`。
- `GET /health` 返回 `env=prod`、`db=connected`。
- 用测试账号写入一条消息后，库中对应字段为 `{"__enc": true, "key_id": "...", ...}`，且接口回读正常。

**失败怎么办**：迁移退出 1 时查密钥是否配置、Mongo 是否可达；修复后重跑（幂等）。若迁移中途失败且已写部分密文，先不要开流量，确认所有记录仍可用同一把钥解出再继续；无法确认时从第 1 步备份恢复后重来。

## 6. 阶段 5：小程序侧配置

**目标**：让体验版/正式版指向生产域名，并完成微信后台的域名、隐私与类目配置。

**前置条件**：阶段 1 备案完成；阶段 3 的 HTTPS 域名可访问。

**具体操作**

1. 修改 [miniprogram/config.js](../miniprogram/config.js)：

   ```js
   const API_BASE = {
     develop: 'http://127.0.0.1:8000',
     trial: 'https://<域名>',
     release: 'https://<域名>',
   }
   ```

   `app.js` 通过 `config.apiBase` 读取，不再改 `app.js`。地址必须与微信后台「开发管理 → 服务器域名 → request 合法域名」完全一致（HTTPS、无端口、无路径）。

2. 微信后台「服务器域名」配置 request 与 uploadFile 合法域名（录音上传走 `uploadFile`）。
3. 填写隐私保护指引，声明收集的信息、用途、第三方（模型、ASR）与删除方式，与隐私政策一致。
4. 如启用主动关怀订阅消息，在公众平台申请模板，把模板 ID 同时填入 `miniprogram/app.js` 的 `subscribeTemplateId` 与后端 `WX_SUBSCRIBE_TEMPLATE_ID`，两边保持一致；留空则前后端都不发起订阅。
5. 确认 [project.config.json](../miniprogram/project.config.json) 的 `urlCheck` 为 `true`，不要用「不校验合法域名」掩盖配置问题。

**验收判据**

- 开发者工具编译无 `[config] ... apiBase 未配置` 报错。
- 体验版真机可完成静默登录与一次消息往返。
- 后台合法域名与 `config.js` 的值逐字符一致。

**失败怎么办**：请求域名不合法时先核对协议、端口、路径与备案；`uploadFile` 单独配置，别只配 request；真机与开发者工具表现不同时以真机为准。

## 7. 阶段 6：上线前验收

**目标**：在真实域名与真实依赖上证明「能登录、能对话、危机链路可用、数据能删能导」，再提交审核。

**前置条件**：阶段 3、4、5 完成；CI 在当前提交上全绿；准备测试账号与测试 openid。

**具体操作**

1. 本地/CI 质量门（代码有改动时重跑；数字以 README 当前基线为准）：

   ```bash
   cd backend && ruff check . && pytest -q
   find miniprogram -name '*.js' -not -path '*/node_modules/*' -print0 | xargs -0 -n1 node --check
   node --test miniprogram/tests/*.test.js
   python scripts/check_docs_facts.py
   python scripts/eval_emotion_p5.py --gate --require-key
   python scripts/eval_long_memory.py --gate --require-key
   ```

   eval 口径与阈值见 [eval-gate.md](eval-gate.md)。

2. 基础与安全验收（真实域名）：

   ```bash
   curl -fsS https://<域名>/health
   curl -fsS https://<域名>/api/v1/crisis/resources
   curl -sS -o /dev/null -w '%{http_code}\n' https://<域名>/api/v1/sessions          # 期望 401
   curl -sSI http://<域名>/ | head -5                                                # 期望 301 到 https
   ```

   另确认：Mongo 端口不对公网开放；容器以非 root 运行；`/health` 的版本与部署一致；连续第 7 次登录触发 429。

3. 功能验收（体验版真机 + 测试账号）：

   - 静默登录成功，`/users/me` 返回同意状态。
   - 发送消息走 SSE：有增量文本、结束有完成帧；中途断网后重进会话能看到已落库的回复。
   - 历史会话、会话详情、长期记忆、打卡、情绪记录可读。
   - 高危样例触发危机卡片，热线为真实号码；转述样例的误报按已知问题记录，不作为阻断。
   - 语音上传与识别（如启用）。
   - 数据导出成功；删除后 30 天内用同一微信重新登录可恢复（B-9），恢复期外新建账号（用测试数据验证，不要动真实学生数据）。
   - 后端关闭流式（如测试环境可配）时，小程序按 JSON 正常渲染，不显示伪造的「我在听。」（B-10）。
   - 抽查库中敏感字段均为 `__enc` 信封，无明文。

4. 只在真实环境才能完成的项（本机演练不能替代）：

   | 项目 | 为什么演练覆盖不到 | 验收方式 |
   |---|---|---|
   | 真实微信登录、内容安全、订阅消息 | 需要真实 AppID/Secret 与微信服务 | 体验版真机走完整登录与一次内容检查 |
   | 真实模型与 ASR | 演练用 mock 或本机网络 | 真实 key 下完成对话与语音各一次 |
   | 域名、ICP、证书链 | 本机自签证书不等于公网可信 | 浏览器/真机无证书告警，`openssl s_client` 验证链 |
   | 提审与发布 | 微信审核是外部流程 | 后台审核通过并发布 |
   | 告警到人 | 需要真实群机器人与值班人 | 触发一次高危，确认值班群收到且无敏感原文 |
   | 备份可恢复 | 本机演练未做真实恢复 | 在预发/生产低峰做一次 `mongorestore` 演练 |

**验收判据**：上述三类全部通过，且质量门无红灯。任何一项失败都不得提审。

**失败怎么办**：按症状定位——登录 40013 查 AppID/Secret；域名请求失败查 `config.js` 与后台合法域名；SSE 无增量查 Nginx 缓冲与超时；危机卡片无热线查 `/crisis/resources` 与阶段 0 电话；导出/列表 500 优先查密钥与迁移。修复后从对应阶段重跑验收，不要只重测失败点。

## 8. 阶段 7：提审与发布

**目标**：通过微信审核并正式发布。

**前置条件**：阶段 6 全部通过；隐私指引、类目、测试账号已填。

**具体操作**

1. 微信开发者工具上传体验版，填写版本号与变更说明。
2. 在后台提交审核：选择类目、填写隐私指引、提供审核测试账号/测试路径与功能说明（尤其危机干预与数据删除入口）。
3. 审核通过后先灰度/全量发布，观察首小时指标（阶段 8）。
4. 发布后 48 小时内保持值班，及时处理审核驳回或线上异常。

**验收判据**：后台状态为「已发布」，正式版真机可完成登录与一次对话。

**失败怎么办**：驳回按理由补材料或调整功能描述；不要用同一版本原样重复提交。若因资质问题被拒，回到阶段 1，不要绕过类目。

## 9. 阶段 8：上线后观察

**目标**：确认服务稳定、危机链路可用、清理调度真的运行，并保留可回滚窗口。

**前置条件**：正式版已发布；日志、监控、告警已接入。

**具体操作**

1. **首小时**：每 5 分钟看 `/health`、5xx 比例、SSE 失败、模型超时、登录失败；抽查一条真实会话的落库与回读。
2. **首日确认 purge 至少成功执行一次**（首轮在启动约 1 小时后）：

   插入一个一次性探针用户，`erase_at` 设为当前时间，等下一轮清理：

   ```bash
   docker compose --profile prod exec -T api python - <<'PY'
   import asyncio
   from app.core.timeutil import now_cst
   from app.db.mongo import mongo

   async def main():
       await mongo.connect()
       await mongo.db.users.delete_many({"openid": "__purge_probe__"})
       await mongo.db.users.insert_one({
           "openid": "__purge_probe__",
           "created_at": now_cst(),
           "deleted_at": now_cst(),
           "erase_at": now_cst(),
       })
       print("probe inserted")

   asyncio.run(main())
   PY
   ```

   1 小时后确认探针已被物理删除：

   ```bash
   docker compose --profile prod exec -T api python - <<'PY'
   import asyncio
   from app.db.mongo import mongo

   async def main():
       await mongo.connect()
       print("remaining:", await mongo.db.users.count_documents({"openid": "__purge_probe__"}))

   asyncio.run(main())
   PY
   ```

   预期 `remaining: 0`，日志出现 `物理删除用户` / `到期数据清理完成`。若仍为 1，按「清理调度未执行」排查：容器是否重启过、`DATA_PURGE_ENABLED`、Mongo 连接、是否未满 1 小时。

3. **首周**：每日备份校验；证书到期检查；错误率与模型成本对比基线；收集 bad case，按 [bad-case-review-template.md](bad-case-review-template.md) 复盘。
4. **告警**：配置 `ALERT_WEBHOOK_URL`，用测试账号触发一次高危，确认值班群收到且消息不含对话原文；未配置时高危只写日志，等于无人值守。
5. **已知残余项观察**（不阻断上线，但要有预期）：密钥轮换按 runbook 执行；清理首轮延迟属已知行为；上传接口无 401 刷新、转述句误判高危等按审查报告排期修复。

**验收判据**：首日无持续 5xx；purge 探针被删除；告警真实到达值班人；备份文件可读。

**失败怎么办**：5xx 持续或登录大面积失败，按第 11 节部署回滚；数据异常按数据回滚；仅清理未执行可单独排查调度，不必整站回滚。

## 10. 哪些结论不能从演练直接继承

[prod-deploy-drill-2026-11-10.md](prod-deploy-drill-2026-11-10.md) 证明的是「编排在本机可跑通」，不等于「生产已就绪」。以下结论必须重新取得：

- 本机自签证书通过 ≠ 公网证书链可信；
- 本机 mock 登录通过 ≠ 真实微信登录与内容安全检查通过；
- 本机 mock 模型通过 ≠ 真实模型 key、配额、超时与内容策略可用；
- 本机 compose 健康 ≠ 云防火墙、DNS、备案、Nginx 真实链路可用；
- 本机 `mongodump` 成功 ≠ 生产备份可恢复；
- 本地质量门全绿 ≠ 微信审核通过。

## 11. 回滚

### 11.1 部署回滚（代码/镜像/配置）

**触发条件**：新版本持续 5xx、登录/对话主链路不可用、SSE 全面失败，且 10 分钟内无法定位修复。

1. 发布前先给当前可用镜像打标签（在阶段 3 构建后执行一次）：

   ```bash
   docker compose --profile prod images
   docker tag <api镜像> xinyu-api:rollback-$(date +%Y%m%d%H%M)
   ```

2. 回滚到上一个镜像：

   ```bash
   docker tag xinyu-api:rollback-<时间戳> <api镜像>
   docker compose --profile prod up -d --no-build --force-recreate api
   ```

3. 若问题来自 `.env` 变更：恢复变更前的 `.env` 备份，再 `up -d --force-recreate api`（同样不能用 `restart`）。
4. 回滚后验证：`/health`、登录、会话列表、一次消息往返。

**注意**：镜像 tag 浮动，长期应改为不可变 tag 或私有 Registry 保留历史版本；没有历史镜像时只能 `git checkout <上一个发布 tag>` 后重新 `build`（不要在服务器上 `git reset --hard`）。

### 11.2 数据回滚

**触发条件**：迁移/重写造成数据不可读、误删、索引或批量更新错误。

1. 先停写，避免回滚期间继续产生新数据：

   ```bash
   docker compose --profile prod stop api nginx
   ```

2. 如有可能，先保留现场（不要直接覆盖）：

   ```bash
   docker compose --profile prod exec -T mongo sh -c \
     'mongodump --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db xinyu --archive' \
     > backup-before-restore-$(date +%Y%m%d%H%M).archive
   ```

3. 从备份恢复（`--drop` 会删除现有集合并按备份重建）：

   ```bash
   docker compose --profile prod exec -T mongo sh -c \
     'mongorestore --quiet --drop -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive' \
     < backup-before-init-<时间戳>.archive
   ```

4. 用**备份对应的那把 `DATA_ENCRYPTION_KEY`** 启动 API，否则密文仍不可读：

   ```bash
   docker compose --profile prod up -d api nginx
   ```

5. 验证：`/health`、会话列表、详情、导出、危机资源。

**注意**：加密迁移没有逆向脚本；回滚只能靠备份恢复。`mongorestore --drop` 会丢弃备份时间点之后写入的数据，执行前必须确认业务可接受并已保留现场备份。API 未停时不要做数据恢复。

## 12. 发布 Gate 清单

| Gate | 必须为真 | 对应阶段 |
|---|---|---|
| G1 资质 | 主体认证、ICP、类目、隐私政策全部通过 | 1 |
| G2 基础设施 | 域名解析、证书链、80/443、Mongo 不对外 | 2 |
| G3 编排 | `docker compose --profile prod config` 无缺失，Mongo healthy | 3 |
| G4 数据 | `init_db` OK、迁移退出 0、词库已灌、密钥已备份 | 4 |
| G5 客户端 | `config.js` trial/release 已填，后台域名一致 | 5 |
| G6 验收 | 质量门全绿 + 真实环境三类验收通过 | 6 |
| G7 审核 | 微信审核通过并发布 | 7 |
| G8 观察 | 首日 purge 探针删除、告警到达、备份可读 | 8 |

G1–G6 任一不满足不得提审；G7 不通过不得发布；G8 不通过按第 11 节处置。
