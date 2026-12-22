# 界面自测探针

`client/__tests__/` 使用 jsdom，不执行媒体查询、布局和图片加载。需要验证实际绘制结果时，可使用本目录的浏览器探针。探针通过本机 Chrome 读取布局和计算样式。

## 运行

先启动独立测试实例，并使用单独的数据目录和端口：

```bash
cd server
KH_DATA_DIR=../_tmp/selftest-data NODE_ENV=production PORT=8421 node index.js
```

构建前端后运行探针：

```bash
npm run build --prefix client
node tools/selftest/ef_v20_run.js
```

`ef_v13_run.js` 和 `ef_v20_run.js` 会读取 `client/dist`，运行结束后删除写入其中的临时探针页面。脚本中的 Chrome 路径、项目路径和端口需按本机环境调整。

## 探针内容

| 文件 | 验证内容 |
| --- | --- |
| `ef_probe_v13.html`、`ef_v13_run.js` | 终末地主题卡片的解锁与切换，以及实验室开关变化后的主题列表 |
| `ef_probe_v20.html`、`ef_v20_run.js` | 用户气泡附图缩略图的尺寸和正文标记，以及「界面动效」开关对应的 `data-motion` 和计算样式 |

## 注意事项

1. 探针 HTML 要通过带时间戳的新文件名写入 `dist`。静态文件可能命中缓存，复用文件名会读到旧页面。
2. `--virtual-time-budget` 会把动画冻结在中间帧，不能用来判断动画是否完成。判断动效时读取 `transition-duration` 或 `animation-name`，或在常驻浏览器中实际点击。
3. 内嵌浏览器面板的视口可能是 0×0。测量宽屏布局时，通过同源 iframe 设置 1440×900 的固定视口，并等待图片和布局就绪后再采样。
4. 探针读取的是构建产物。修改源码后先重新构建前端，再启动或刷新测试实例。
