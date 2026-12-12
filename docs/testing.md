# 自动测试

优先对公开函数的输入和输出做断言；只有跨组件的行为才启动生成器、核心或隔离的更新事务。测试代码和替身都放在 `tests/`，不向应用添加测试开关、依赖或分支，不使用真实订阅和设备配置。

## 本地运行

前端测试使用 Node.js 自带的测试器：

```sh
npm test
```

后端单元测试只需要带 `fs`、`math` 模块的 ucode，不需要安装或运行 sing-box：

```sh
UCODE=/usr/bin/ucode python3 scripts/test-python.py --suite unit
UCODE=/usr/bin/ucode python3 scripts/test-python.py --suite unit -k network
UCODE=/usr/bin/ucode python3 scripts/test-python.py --suite guards
```

`-k` 按测试名称筛选，支持子串和 `*` 通配符。依赖缺失、用例被跳过、筛选结果为空都会失败，不能把未执行误报为通过。

集成测试另外需要配对的 sing-box 1.14.x、curl 和 openssl。核心不需要常驻运行；测试自行创建临时配置，网络用例只连接本机测试服务。

```sh
UCODE=/usr/bin/ucode SING_BOX=/usr/bin/sing-box python3 scripts/test-python.py --suite integration
UCODE=/usr/bin/ucode SING_BOX=/usr/bin/sing-box python3 scripts/test-python.py
```

最后一条包含单元、反向检查和集成测试。在现有开发容器中执行时，把源码放在容器的 `/tmp` 下运行；不要覆盖 `/etc` 或正在使用的配置。生产包仍由 CI 构建。

## 防护与断言

| 风险 | 单元或前端断言 | 跨组件验证 |
| --- | --- | --- |
| 清空订阅、过滤列表时保存失败 | `node-references.test.mjs`：空列表走删除选项，保存失败保留页面状态 | 原有订阅清理、策略测试 |
| `network` 数组或 `null` 改变协议 | `unit/test_node_import.py`：缺省、空值、单项、双项、顺序、重复及非法类型 | `test_subscription_import.py`：原始输入核心检查、生成结果及协议含义 |
| `insecure=0/false` 被当成开启 | `unit/test_share_links.py`：明确布尔值矩阵及 RPC/订阅解析一致性 | 共享解析结果进入现有生成测试 |
| HTTPS 等协议缺省端口错误 | 同上：协议 × 域名/IPv4/IPv6 × 缺省/空/显式端口 | `test_share_link_generation.py`：生成的端口、TLS 和真实核心 |
| 无效 SS 加密方式或身份字段被接受 | 同上：多种编码的拒绝用例；缺失密码/身份字段；RPC 一致性 | 编辑器每种 SS 加密方式通过真实核心 |
| 密码、名称或嵌套 URL 被截断、重复解码 | 同上：对确定性的编码组合断言原始值，而不是只断言导入成功 | 生成结果再次断言路径、密码、名称 |
| 带端口或 IPv6 的 Host 不能保存 | `node-import-fields.test.mjs`：接受、拒绝矩阵与三个字段绑定 | 原生导入/生成保留 Host 顺序及内容 |
| 大订阅被截断后清理旧节点 | `unit/test_command_output.py`：512 KiB 前/等于/后边界，高文件描述符 | `test_subscription_integrity.py`：明文/Base64 超限、缺状态、传输失败均不提交且保留全部旧节点 |
| 共享节点图反复递归、缓存掩盖错误 | 后端 `unit/test_node_model.py`；前端 `node-graph.test.mjs`：实际表单绑定、共享分组、循环、缺失引用、未保存修改及缓存生命周期 | 生成器和引用完整性测试 |
| 全局环境与方案串写 | `unit/test_profile_model.py`、`unit/test_profile_command.py`：工厂五方案、九个全局字段、独立嗅探及四级 apply | `test_client_transaction.py`：只重启客户端、停止状态、校验失败及回滚 |
| 非活动方案失效节点被误替换或意外激活 | `dangling-nodes.test.mjs`、方案模型单元：红色提示、确认保留 ID、内部标签与环校验 | `test_subscription_transaction.py`、`test_client_transaction.py`：分层保护、严格激活和解析器验证 |
| 慢订阅阻塞保存或覆盖并发修改 | `unit/test_config_state.py`、`profile-store.test.mjs`：独立版本和保留草稿基线 | `test_transaction_concurrency.py`：真实进程与 flock、阻塞抓取期间读取／三卡保存、最新活动方案、5 秒超时、进程终止释放锁 |
| 直连订阅被透明代理重新接管 | `test_fetch_bypass.py`：组冲突、参数原样传递、两条链的 GID return 顺序与反向检查 | OpenWrt 原生 `capsh` 下 curl、本机 HTTP、Redirect 与 TUN 的 `nft -c` |
| 订阅源更新拨号参数时覆盖本地修改 | `test_subscription_integrity.py`：区分来源默认值、本地覆盖和显式清空 | 订阅更新后检查有效参数和依赖 |
| 转换成功但原始配置非法，或更新后无法启动 | 转换单元测试验证转换约定 | 原始/生成配置分别由真实核心检查；事务覆盖重载失败、进程退出、回滚冲突及原服务状态 |
| 观测页在大连接列表、分组或日志下重复工作 | `observability.test.mjs`：分页和筛选、折叠分组、慢请求、切换实例竞态 | `test_runtime.py`：日志只返回最近约 256 KiB 的完整行 |

`tests/guards/test_regressions.py` 在临时副本中逐项恢复九种错误：SS 方式校验缺失、HTTPS 端口错误、无限次分隔 `://`、Hy2 布尔字符串误判、Base64 密码重复解码、名称重复编码、network 数组原样存储、null 不再忽略、截断前缀被接受。每项先证明原版对应测试通过，再要求改坏后的同一个测试出现断言失败。变体不能编译、运行异常、跳过或替换锚点失效，均使检查失败。

## 测试边界与效率

ucode 测试执行实际解析器和转换器。共享测试适配器只在临时副本中替换依赖 OpenWrt `/sbin/validate_data` 的校验函数，并提供 LuCI 编码、UCI 等外部模块替身；这些替身不证明 OpenWrt 原生校验器或真实浏览器行为。编码断言使用预期原文，转换器测试不会用假核心返回成功来冒充验证。`importNode` 单元测试与负责原始核心校验的 `importNodes` 集成测试分别运行。

固定地址、虚构凭据和确定性组合让失败可复现。批量输入在一次解释器调用中检查，避免为每个排列启动核心或浏览器；原有核心、更新、回滚测试继续保留。新增字段应补语义断言和拒绝用例，不能只增加“执行成功”的计数。

前端图校验单独测试，不能由后端模型测试代替。`node-graph.test.mjs` 在隔离 JavaScript 环境中执行实际表单构造函数，取得分组、基节点和上游字段绑定的校验器，再断言结果和工作量。共享 DAG 同时限制配置读取和集合查询；只统计配置读取会漏掉“解析已缓存，但遍历仍重复”的情况。测试在临时源码字符串中分别去掉两种缓存，确认工作量断言均会失败。计数及运行上限都在测试环境中，不进入应用代码；每次校验均重新读取未保存的表单值和当前配置。

CI 顺序执行单元、反向检查、集成，全部通过后构建 APK/IPK 并运行前端测试。不安装浏览器或新增第三方测试框架；同一 PR 的旧运行会被取消，后端任务最多运行 20 分钟。ucode 和核心仍固定版本并核对下载摘要。浏览器缓存、LuCI 检查式应用的确认请求、真实设备网络行为属于独立验收范围，不能用单元测试通过替代。

## 统一原生方案的回归

`unit/test_policy.py` 检查四个预置的路由/DNS 语义、只读边界、DNS 参数解析和原生嵌套字段保留；`unit/test_ip_resource.py` 拒绝含域名或逻辑条件的 IP 资源，检查两种地址族来自同一源。`native-policy.test.mjs` 检查共同编辑器、隐藏配置保留和原生引用删除保护。

`test_generator.py` 用实际 1.14 核心检查五种方案、不同接管后端、复杂原生 DNS 和逻辑规则、节点及依赖。`test_dns_evaluation.py` 启动两个本地解析器和核心，验证域名、取反和原生规则集的实际查询去向。资源与订阅更新的失败恢复由事务测试覆盖。

防火墙模板还需在 OpenWrt 中运行实际 utpl 和 `fw4 check`；本地容器的端到端验收另外检查 Redirect/TProxy/TUN、接口和来源 CIDR/MAC、IPv6、共享 IP 资源、FakeIP、原生远程 SRS 以及安装包重装。容器共享宿主内核，不能据此宣称实体路由器性能或长期稳定性已验收。

本轮实际安装、LAN 数据面和设备权限边界见 [2026-12-07 验证记录](native-routing-validation-2026-12-07.md)。

Stage 2 的事务测试执行真实 shell、ucode、独立配置和 `flock`，客户端候选由实际 sing-box 检查；UCI 用临时 JSON 适配器，网络和服务进程用可控替身。原生容器另验 UCI、GID 和 nft 语法，范围与结果见 [Gate 2 记录](stage2-gate2.md)。这些检查不替代 Stage 4 的完整构建安装与数据面验收。
