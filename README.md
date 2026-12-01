# lovod-lookout

```bash
git clone --recurse-submodules https://github.com/lovodllt/lovod-lookout.git
cd lovod-lookout
npm --prefix work/agent-board-web ci
npm --prefix work/agent-board-preview ci
npm --prefix work/agent-board-web run build
npm --prefix work/agent-board-preview start
```

```bash
npm --prefix work/agent-board-web run dev -- --strictPort
npm --prefix work/agent-board-preview test
```

## 多电脑同步与手机访问

在仓库根目录按上文完成安装和前端构建，并保持端口 4780 的本机后端在线。同步服务绑定到 127.0.0.1:4781。登录 Tailscale 并让手机和其他电脑加入同一私网后，手机使用 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 提供的 HTTPS 入口访问。

在同步主机上先运行第一条命令，再打开一个新终端在前台运行第二条命令。

```bash
tailscale serve --bg http://127.0.0.1:4781
BOARD_SYNC_URL='https://machine.example.ts.net' BOARD_SYNC_OWNER='you@example.com' npm --prefix work/agent-board-preview run sync:hub
```

其中 `BOARD_SYNC_URL` 填 `tailscale serve` 输出的完整 HTTPS 地址，`BOARD_SYNC_OWNER` 填你自己的 Tailscale 登录名，按需可用 `BOARD_SYNC_ALIASES` 传入逗号分隔的其他私网 HTTPS 地址以兼容旧连接。

另一台电脑可克隆同一版本和子模块，或使用主机打包的电脑端压缩包。若要启用设备管理中的“下载电脑端”，仅需在打包机器先运行 `python3 work/agent-board-preview/pack_sync_agent.py`，并在上述启动命令前加上 `BOARD_SYNC_BUNDLE="$PWD/outputs/lovod-lookout-computer.zip"`。

手机可直接打开该私网 HTTPS 地址。接入其他电脑时，在网页的设备管理中生成单次有效且 10 分钟到期的配对码，到目标电脑执行页面给出的两条命令完成连接。已配对机器后续运行 `npm --prefix work/agent-board-preview run sync:agent` 即可重连。有可用控制接口的设备通过 Codex 原生队列发送消息，并支持回答会话问题。

[同步入口改名、第三方域名与 GPT Sites 中转](docs/同步入口与域名.md)

[新版前端](http://127.0.0.1:5173/) · [后端启动与配置](work/agent-board-preview/README.md) · [需求与接口约定](docs/需求与接口约定.md)
