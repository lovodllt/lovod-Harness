# lovod-Harness

```bash
git clone --recurse-submodules https://github.com/lovodllt/lovod-Harness.git
cd lovod-Harness
npm --prefix work/agent-board-web ci
npm --prefix work/agent-board-web run build
npm --prefix work/agent-board-preview start
```

```bash
npm --prefix work/agent-board-web run dev -- --strictPort
npm --prefix work/agent-board-preview test
```

[新版前端](http://127.0.0.1:5173/) · [后端启动与配置](work/agent-board-preview/README.md) · [需求与接口约定](docs/需求与接口约定.md)
