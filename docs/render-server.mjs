// 与时百宝箱「视频转铃声」解析服务（Cloudflare Worker）
//
// 部署：Cloudflare 控制台 → Workers → 创建 Worker → 粘贴本文件全部代码 → 部署。
// 然后把 Worker 地址（https://xxx.workers.dev）填回网页的「解析服务设置」。
//
// 接口：
//   GET /parse?url=<视频链接>  → JSON { title, audioUrl } 或 { title, videoUrl }
//   GET /proxy?url=<媒体直链>  → 转发媒体文件（带 CORS，尽量转发 Range）
//
// 说明：只解析公开内容，不绕过 DRM / 付费 / 登录墙。
// 请只下载你有权使用的内容，尊重作者版权与平台规则。

const UA_MOBILE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const UA_DESKTOP =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
// X 网页端公开 bearer（所有访客共用，非个人凭据）
const X_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
// YouTube InnerTube 公开客户端 key
const YT_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Content-Type",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

async function fetchText(url, opts = {}) {
  const resp = await fetch(url, { redirect: "follow", ...opts });
  return { resp, text: await resp.text(), finalUrl: resp.url };
}

function headers(ua, referer, extra = {}) {
  return { "User-Agent": ua, ...(referer ? { Referer: referer } : {}), ...extra };
}

function firstMatch(s, re) {
  const m = (s || "").match(re);
  return m ? m[1] : null;
}

function unescapeUrl(u) {
  return (u || "")
    .replace(/\\u002F/g, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&");
}

/* 在任意 JSON 里递归找媒体直链，优先音频、其次视频 */
function walkForMedia(node, found, depth = 0) {
  if (!node || depth > 12) return;
  if (typeof node === "string") {
    const u = unescapeUrl(node);
    if (/^https?:\/\//.test(u)) {
      if (/\.(m4a|mp3|aac)(\?|$)/i.test(u) && !found.audio) found.audio = u;
      else if (/\.(mp4|mov|webm)(\?|$)/i.test(u) && !/watermark|logo|preview|sample/i.test(u)) {
        if (!found.video) found.video = u;
      }
    }
    return;
  }
  if (Array.isArray(node)) { node.forEach(v => walkForMedia(v, found, depth + 1)); return; }
  if (typeof node === "object") Object.values(node).forEach(v => walkForMedia(v, found, depth + 1));
}

/* 通用页面抓取：og:video、JSON-LD、<video>、页面内 mp4/m4a 直链 */
function scrapeGeneric(html, found) {
  const metas = ["og:video:secure_url", "og:video:url", "og:video", "twitter:player:stream"];
  for (const k of metas) {
    const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]+content=["']([^"']+)["']`, "i"))
      || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${k}["']`, "i"));
    if (m && !found.video) found.video = unescapeUrl(m[1]);
  }
  const urls = html.match(/https?:\\?\/\\?\/[^\s"'<>\\]+?\.(?:mp4|m4a|mp3)(?:\?[^\s"'<>\\]*)?/gi) || [];
  for (const raw of urls) {
    const u = unescapeUrl(raw);
    if (/watermark|logo|preview|sample|trailer/i.test(u)) continue;
    if (/\.(m4a|mp3)(\?|$)/i.test(u)) { if (!found.audio) found.audio = u; }
    else if (!found.video) found.video = u;
  }
  // 页面内嵌 JSON 状态
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1];
    const jm = body.match(/(?:window\.__[A-Z_]+__|__INITIAL_STATE__|__NEXT_DATA__)[\s\S]*?(\{[\s\S]*\})/);
    if (jm) {
      try { walkForMedia(JSON.parse(jm[1]), found); } catch (e) { /* 忽略 */ }
    }
  }
}

/* ---------------- 各平台解析 ---------------- */

async function parseDouyin(url, html, finalUrl) {
  let id = firstMatch(finalUrl + " " + url, /\/video\/(\d+)/)
    || firstMatch(html, /"aweme_id"\s*:\s*"?(\d{10,})/)
    || firstMatch(finalUrl, /(\d{15,})/);
  if (id) {
    try {
      const { text } = await fetchText(
        "https://www.iesdouyin.com/web/api/v2/aweme/iteminfo/?item_ids=" + id,
        { headers: headers(UA_MOBILE, "https://www.iesdouyin.com/share/video/" + id + "/") });
      const data = JSON.parse(text);
      const item = data.item_list && data.item_list[0];
      if (item) {
        const found = {};
        walkForMedia(item.music, found);
        const play = item.video && item.video.play_addr && item.video.play_addr.url_list
          && item.video.play_addr.url_list[0];
        if (play) found.video = unescapeUrl(play).replace("playwm", "play");
        return { title: item.desc || "抖音视频", ...pick(found) };
      }
    } catch (e) { /* 落到分享页抓取 */ }
    const share = await fetchText("https://www.iesdouyin.com/share/video/" + id + "/",
      { headers: headers(UA_MOBILE) });
    html = share.text;
  }
  const found = {};
  const play = firstMatch(html, /"play_addr"[\s\S]{0,400}?"url_list"\s*:\s*\[\s*"([^"]+)"/);
  if (play) found.video = unescapeUrl(play).replace("playwm", "play");
  scrapeGeneric(html, found);
  if (found.video) found.video = found.video.replace("playwm", "play");
  return { title: pageTitle(html) || "抖音/TikTok 视频", ...pick(found) };
}


async function biliJson(url, referer) {
  // B站对机房 IP 有风控，先取 buvid 指纹 cookie 再请求接口
  let cookie = "";
  try {
    const spi = await (await fetch("https://api.bilibili.com/x/frontend/finger/spi",
      { headers: headers(UA_DESKTOP, "https://www.bilibili.com/") })).json();
    if (spi.data) cookie = `buvid3=${spi.data.b_3}; buvid4=${spi.data.b_4}`;
  } catch (e) { /* 无 cookie 也试 */ }
  const h = headers(UA_DESKTOP, referer || "https://www.bilibili.com/");
  if (cookie) h["Cookie"] = cookie;
  const resp = await fetch(url, { headers: h });
  return resp.json().catch(() => null);
}

async function parseBilibili(url, finalUrl, html) {
  const bvid = firstMatch(finalUrl + " " + url + " " + html, /(BV[0-9A-Za-z]{10})/);
  const aid = firstMatch(finalUrl, /\/av(\d+)/);
  if (!bvid && !aid) { const f = {}; scrapeGeneric(html, f); return { title: pageTitle(html), ...pick(f) }; }
  // view 接口对机房 IP 常返回反爬 HTML，改用 pagelist 取 cid
  const listUrl = bvid
    ? "https://api.bilibili.com/x/player/pagelist?bvid=" + bvid
    : "https://api.bilibili.com/x/player/pagelist?aid=" + aid;
  const list = await biliJson(listUrl);
  const page = list && list.data && list.data[0];
  if (!page) throw new Error("B站接口未返回视频信息（可能需登录或已删除）");
  const data = { title: page.part || "B站视频" };
  const cid = page.cid, bv = bvid;
  // fnval=16 取 DASH，优先只要音频流（更小、解码更快）
  const playUrl = "https://api.bilibili.com/x/player/playurl?" + (bv ? "bvid=" + bv : "aid=" + aid) + `&cid=${cid}&fnval=16&fnver=0&fourk=1`;
  const play = await biliJson(playUrl, "https://www.bilibili.com/video/" + bv) || {};
  const pd = play.data || {};
  const audios = (pd.dash && pd.dash.audio) || [];
  if (audios.length) {
    audios.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    return { title: data.title, audioUrl: audios[0].baseUrl || audios[0].base_url };
  }
  const durl = pd.durl || [];
  if (durl.length) return { title: data.title, videoUrl: durl[0].url };
  throw new Error("B站未返回可下载源（大会员/付费内容无法获取）");
}

async function parseWeibo(url, finalUrl, html) {
  const id = firstMatch(finalUrl, /\/status\/([0-9A-Za-z]+)/)
    || firstMatch(finalUrl, /\/detail\/(\d+)/)
    || firstMatch(finalUrl, /weibo\.cn\/\d+\/(\d+)/);
  const found = {};
  let title = "";
  if (id) {
    try {
      const resp = await fetch("https://m.weibo.cn/statuses/show?id=" + id,
        { headers: headers(UA_MOBILE, "https://m.weibo.cn/") });
      const data = (await resp.json()).data;
      if (data) {
        walkForMedia(data, found);
        title = (data.page_info && data.page_info.title)
          || (data.text || "").replace(/<[^>]+>/g, "").slice(0, 60);
      }
    } catch (e) { /* 落到页面抓取 */ }
  }
  if (!found.audio && !found.video) scrapeGeneric(html, found);
  return { title: title || pageTitle(html) || "微博视频", ...pick(found) };
}

async function parseXhs(url, html) {
  const found = {};
  scrapeGeneric(html, found);
  if (!found.audio && !found.video) {
    // 桌面 UA 再试一次
    const d = await fetchText(url, { headers: headers(UA_DESKTOP) });
    scrapeGeneric(d.text, found);
    html = d.text;
  }
  if (!found.audio && !found.video)
    throw new Error("没找到视频源：图文笔记没有视频，或该笔记需要登录查看");
  return { title: pageTitle(html) || "小红书视频", ...pick(found) };
}

async function parseX(url) {
  const id = firstMatch(url, /status\/(\d+)/);
  if (!id) throw new Error("无法识别 X 帖子链接");
  // 通道 1：FxTwitter
  try {
    const resp = await fetch("https://api.fxtwitter.com/status/" + id,
      { headers: headers(UA_DESKTOP) });
    if (resp.ok) {
      const t = (await resp.json()).tweet;
      const vids = (t && t.media && t.media.videos) || [];
      if (vids.length) {
        let best = vids[0].url;
        const fmts = (vids[0].formats || []).filter(f => f.url && f.container === "mp4");
        if (fmts.length) { fmts.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0)); best = fmts[0].url; }
        return { title: (t.text || "X 视频").slice(0, 60), videoUrl: best };
      }
    }
  } catch (e) { /* 继续下一通道 */ }
  // 通道 2：访客 GraphQL（敏感内容访客不可见，会失败并给出提示）
  const guestResp = await fetch("https://api.twitter.com/1.1/guest/activate.json", {
    method: "POST",
    headers: { Authorization: "Bearer " + decodeURIComponent(X_BEARER), "User-Agent": UA_DESKTOP },
  });
  const guest = await guestResp.json().catch(() => ({}));
  if (!guest.guest_token) throw new Error("X 解析失败（访客通道不可用）");
  const features = {
    creator_subscriptions_tweet_preview_api_enabled: true,
    premium_content_api_read_enabled: false,
    communities_web_enable_tweet_community_results_fetch: true,
    c9s_tweet_anatomy_moderator_badge_enabled: true,
    responsive_web_grok_analyze_button_fetch_trends_enabled: false,
    responsive_web_grok_analyze_post_followups_enabled: false,
    responsive_web_jetfuel_frame: false,
    responsive_web_grok_share_attachment_enabled: false,
    responsive_web_grok_annotations_enabled: false,
    articles_preview_enabled: true,
    responsive_web_edit_tweet_api_enabled: true,
    graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
    view_counts_everywhere_api_enabled: true,
    longform_notetweets_consumption_enabled: true,
    responsive_web_twitter_article_tweet_consumption_enabled: true,
    tweet_awards_web_tipping_enabled: false,
    responsive_web_grok_show_grok_translated_post: false,
    responsive_web_grok_analysis_button_from_backend: false,
    post_ctas_fetch_enabled: false,
    freedom_of_speech_not_reach_fetch_enabled: true,
    standardized_nudges_misinfo: true,
    tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
    longform_notetweets_rich_text_read_enabled: true,
    longform_notetweets_inline_media_enabled: false,
    responsive_web_grok_image_annotation_enabled: false,
    responsive_web_grok_imagine_annotation_enabled: false,
    responsive_web_grok_community_note_auto_translation_is_enabled: false,
    responsive_web_enhance_cards_enabled: false,
  };
  const variables = { tweetId: id, withCommunity: false, includePromotedContent: false, withVoice: false };
  const qids = ["tCVRZ3WCvoj0BVO7BKnL-Q", "GZsN2Pc4knAoit6pXa4HSA", "2ICDjqPd81tulZcYrtpTuQ"];
  for (const qid of qids) {
    try {
      const u = "https://api.x.com/graphql/" + qid + "/TweetResultByRestId"
        + "?variables=" + encodeURIComponent(JSON.stringify(variables))
        + "&features=" + encodeURIComponent(JSON.stringify(features))
        + "&fieldToggles=" + encodeURIComponent(JSON.stringify({ withArticleRichContentState: false }));
      const resp = await fetch(u, {
        headers: {
          Authorization: "Bearer " + decodeURIComponent(X_BEARER),
          "x-guest-token": guest.guest_token,
          "User-Agent": UA_DESKTOP,
        },
      });
      if (!resp.ok) continue;
      const body = await resp.text();
      if (/TweetTombstone|BlurredMediaTombstone/.test(body))
        throw new Error("该帖子为敏感/受限内容，访客模式不可见，无法解析");
      const found = {};
      walkForMedia(JSON.parse(body), found);
      const title = firstMatch(body, /"full_text"\s*:\s*"([^"]{1,80})/) || "X 视频";
      if (found.video) return { title, videoUrl: found.video };
    } catch (e) {
      if (/敏感/.test(e.message)) throw e;
    }
  }
  throw new Error("X 解析失败：帖子可能已删除、受限或没有视频");
}

async function parseYouTube(url) {
  const id = firstMatch(url, /(?:youtu\.be\/|v=|shorts\/|embed\/)([0-9A-Za-z_-]{11})/);
  if (!id) throw new Error("无法识别 YouTube 链接");
  const clients = [
    { name: "ANDROID", version: "20.10.38", idHeader: "3",
      ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 15) gzip",
      extra: { androidSdkVersion: 35, osName: "Android", osVersion: "15" } },
    { name: "IOS", version: "20.10.4", idHeader: "5",
      ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)",
      extra: { deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.3.2.22D82" } },
  ];
  for (const cl of clients) {
    try {
      const resp = await fetch(
        "https://www.youtube.com/youtubei/v1/player?key=" + YT_KEY + "&prettyPrint=false", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-YouTube-Client-Name": cl.idHeader,
            "X-YouTube-Client-Version": cl.version,
            "User-Agent": cl.ua,
          },
          body: JSON.stringify({
            context: { client: { clientName: cl.name, clientVersion: cl.version, hl: "en", gl: "US", ...cl.extra } },
            videoId: id, racyCheckOk: true, contentCheckOk: true,
          }),
        });
      if (!resp.ok) continue;
      const root = await resp.json();
      if (!root.playabilityStatus || root.playabilityStatus.status !== "OK") continue;
      const title = (root.videoDetails && root.videoDetails.title) || "YouTube 视频";
      const sd = root.streamingData || {};
      const adaptive = sd.adaptiveFormats || [];
      // 优先 mp4a 音频流（iOS 可解码），其次任意音频流
      let best = null;
      for (const f of adaptive) {
        if (!f.url || !(f.mimeType || "").startsWith("audio/")) continue;
        const score = (f.bitrate || 0) + ((f.mimeType || "").includes("mp4a") ? 1e9 : 0);
        if (!best || score > best.score) best = { url: f.url, score };
      }
      if (best) return { title, audioUrl: best.url };
      const muxed = (sd.formats || []).find(f => f.url);
      if (muxed) return { title, videoUrl: muxed.url };
    } catch (e) { /* 试下一个客户端 */ }
  }
  throw new Error("YouTube 解析失败：年龄限制/付费/DRM 内容无法获取，或网络无法访问 YouTube");
}

function pageTitle(html) {
  const m = (html || "").match(/<title[^>]*>([^<]+)<\/title>/i);
  return m ? m[1].trim().slice(0, 60) : "";
}

function pick(found) {
  if (found.audio) return { audioUrl: found.audio };
  if (found.video) return { videoUrl: found.video };
  throw new Error("没有找到可提取的音乐源（可能需登录、为付费/DRM 内容，或页面结构已变化）");
}

async function parse(url) {
  // 直链
  if (/\.(mp4|mov|webm|m4a|mp3|aac)(\?|$)/i.test(url)) {
    return /\.(m4a|mp3|aac)(\?|$)/i.test(url)
      ? { title: "直链音频", audioUrl: url }
      : { title: "直链视频", videoUrl: url };
  }
  if (/\.m3u8(\?|$)/i.test(url))
    throw new Error("暂不支持 m3u8 直链，请改用上传文件方式");

  const host = new URL(url).hostname;
  if (/(^|\.)(x\.com|twitter\.com)$/.test(host)) return parseX(url);
  if (/(youtube\.com|youtu\.be)$/.test(host)) return parseYouTube(url);

  const { text: html, finalUrl } = await fetchText(url, { headers: headers(UA_MOBILE) });
  const fh = new URL(finalUrl).hostname;
  if (/douyin|iesdouyin|tiktok/.test(fh)) return parseDouyin(url, html, finalUrl);
  if (/bilibili|b23\.tv/.test(fh)) return parseBilibili(url, finalUrl, html);
  if (/weibo/.test(fh)) return parseWeibo(url, finalUrl, html);
  if (/xiaohongshu|xhslink/.test(fh)) return parseXhs(finalUrl, html);

  const found = {};
  scrapeGeneric(html, found);
  return { title: pageTitle(html) || "网页视频", ...pick(found) };
}

/* ---------------- 入口 ---------------- */

async function handler(request) {
    const u = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    if (u.pathname === "/parse") {
      const target = u.searchParams.get("url");
      if (!target) return json({ error: "缺少 url 参数" }, 400);
      try {
        return json(await parse(target));
      } catch (e) {
        return json({ error: e.message || "解析失败" }, 502);
      }
    }

    if (u.pathname === "/proxy") {
      const target = u.searchParams.get("url");
      if (!target) return json({ error: "缺少 url 参数" }, 400);
      const reqHeaders = { "User-Agent": UA_MOBILE };
      const range = request.headers.get("Range");
      if (range) reqHeaders["Range"] = range;
      // 部分平台校验 Referer，按域名补上
      try {
        const h = new URL(target).hostname;
        if (/bilivideo|bilibili/.test(h)) reqHeaders["Referer"] = "https://www.bilibili.com/";
        else if (/douyin|iesdouyin|tiktok|byteimg|amemv/.test(h)) reqHeaders["Referer"] = "https://www.douyin.com/";
        else if (/weibo|sinaimg/.test(h)) reqHeaders["Referer"] = "https://weibo.com/";
        else if (/xiaohongshu|xhscdn/.test(h)) reqHeaders["Referer"] = "https://www.xiaohongshu.com/";
      } catch (e) { /* 忽略 */ }
      const resp = await fetch(target, { headers: reqHeaders, redirect: "follow" });
      const out = new Headers(CORS);
      for (const k of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
        const v = resp.headers.get(k);
        if (v) out.set(k, v);
      }
      return new Response(resp.body, { status: resp.status, headers: out });
    }

    return json({ ok: true, usage: "GET /parse?url=... | GET /proxy?url=..." });
  }

import { createServer } from "node:http";
const port = process.env.PORT || 10000;
createServer(async (req, res) => {
  try {
    const url = "http://" + req.headers.host + req.url;
    const resp = await handler(new Request(url, { method: req.method, headers: req.headers }));
    res.writeHead(resp.status, Object.fromEntries(resp.headers));
    if (resp.body) { for await (const chunk of resp.body) res.write(chunk); }
    res.end();
  } catch (e) { res.writeHead(500); res.end(String(e)); }
}).listen(port, () => console.log("listening", port));
