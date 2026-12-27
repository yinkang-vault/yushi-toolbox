# 视频转铃声（网页版 / PWA）

与时百宝箱的 iOS 方案：不用上架、不用开发者账号、不用 7 天续签。
iPhone 用 Safari 打开网页，添加到主屏幕，图标和打开方式跟 App 一样。
将来做原生 iOS App 时，这个页面也可以直接嵌入 WebView。

功能：粘贴视频链接（抖音 / B站 / 微博 / 小红书 / X / YouTube 等公开视频）
或上传视频/音频文件 → 自动提取音乐 → 波形上选不超过 30 秒的片段
（试听、淡入淡出）→ 生成 MP3 铃声 → 分享保存 → 设为 iPhone 铃声。

> 只处理公开内容，请只下载你有权使用的音乐，尊重作者版权与平台规则。
> 上传文件在本机浏览器内处理，不上传服务器。

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `index.html` | 工具页面（单文件，MP3 编码用 lamejs CDN） |
| `manifest.webmanifest` / `icon.png` | 添加到主屏幕的图标与全屏模式 |
| `worker.js` | 链接解析服务（Cloudflare Worker，免费部署） |

## 第一步：托管网页（GitHub Pages）

把本目录文件放进 GitHub 仓库的 `docs/` 目录，然后：

1. 打开仓库 → Settings → Pages
2. Source 选 **Deploy from a branch**，Branch 选 `main`，目录选 **/docs**，保存
3. 等一两分钟，访问 `https://<你的用户名>.github.io/<仓库名>/` 即可打开

## 第二步：部署解析服务（Cloudflare Worker，免费）

链接解析需要这个小服务转发（浏览器直接解析会被各平台拦截）。
上传文件方式不需要它，可以跳过。

1. 注册 [Cloudflare](https://dash.cloudflare.com/sign-up) 免费账号（邮箱即可）
2. 左侧菜单 **Workers & Pages** → **Create** → **Create Worker**
3. 名字随便起（例如 `ringtone-parse`），点 **Deploy** 先部署默认代码
4. 点 **Edit code**，删掉默认代码，把 `worker.js` 的全部内容粘贴进去，点 **Deploy**
5. 记下 Worker 地址，形如 `https://ringtone-parse.<你的子域名>.workers.dev`
6. 打开工具网页 → 底部「解析服务设置」→ 填入该地址 → 保存

免费额度每天 10 万次请求，自己用绰绰有余。

验证：浏览器打开 `https://你的Worker地址/`，看到 `{"ok":true,...}` 即部署成功。

## 第三步：iPhone 添加到主屏幕

1. 用 **Safari** 打开 GitHub Pages 的网页地址
2. 点底部中间的**分享**按钮 → 往下滑选「**添加到主屏幕**」→ 添加
3. 主屏幕会出现「视频转铃声」图标，点开是全屏界面，和 App 一样

## 设为铃声

- **iOS 26 及以上**：生成铃声后点「分享 / 保存铃声」→「存储到文件」；
  打开「文件」App，长按铃声文件 →「共享」→「用作铃声」。
- **旧版 iOS**：把铃声存到「文件」，用免费的「库乐队」（GarageBand）导入，
  「共享」→「电话铃声」→「导出」，选择标准电话/短信铃声。

## 已知限制

- iOS Safari 音频解码支持有限：个别编码的视频（如某些 HEVC/Opus 音轨）会解码失败，
  换 mp4 / m4a / mp3 格式，或用链接解析方式（解析服务优先取 AAC 音频流）。
- X 敏感/受限帖子访客不可见，无法解析；付费、DRM、需登录内容不支持。
- YouTube 解析依赖 InnerTube 客户端版本，失效时需更新 `worker.js` 里的客户端版本号。
- MP3 编码组件 lamejs 从 CDN 加载，离线或 CDN 不通时无法生成（页面会提示）。
