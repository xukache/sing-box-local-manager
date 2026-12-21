export const PRESET_CATALOG = [
  {
    id: 'ai',
    name: 'AI 服务',
    description: 'OpenAI / ChatGPT、Claude、Gemini / Antigravity、Cursor、Perplexity、HuggingFace 等',
    domain_suffix: [
      'openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com', 'auth0.openai.com', 'sora.com',
      'anthropic.com', 'claude.ai', 'claude.com', 'claudeusercontent.com',
      'gemini.google.com', 'generativelanguage.googleapis.com', 'aistudio.google.com', 'makersuite.google.com',
      'deepmind.google', 'deepmind.com', 'notebooklm.google.com', 'labs.google', 'antigravity.google', 'bard.google.com',
      'daily-cloudcode-pa.googleapis.com', 'cloudcode-pa.googleapis.com', 'autopush-cloudcode-pa.googleapis.com',
      'daily-cloudcode-pa.sandbox.googleapis.com', 'aicode.googleapis.com',
      'antigravity-cli-auto-updater-974169037036.us-central1.run.app',
      'cursor.sh', 'cursor.com', 'cursor-cdn.com',
      'perplexity.ai', 'x.ai', 'grok.com', 'poe.com', 'mistral.ai', 'cohere.com', 'groq.com', 'openrouter.ai',
      'huggingface.co', 'hf.co', 'replicate.com', 'together.ai', 'fireworks.ai',
      'codeium.com', 'windsurf.com', 'githubcopilot.com', 'copilot.github.com', 'ciciai.com', 'dify.ai',
    ],
    ip_cidr: [],
  },
  {
    id: 'google',
    name: 'Google 服务',
    description: 'Google 搜索、Gmail、Cloud、Chrome、Android 与常用静态资源域名',
    domain_suffix: [
      'google.com', 'googleapis.com', 'gstatic.com', 'googleusercontent.com', 'ggpht.com',
      'gvt1.com', 'gvt2.com', 'gvt3.com', 'gmail.com', 'googlemail.com', 'goo.gl', 'g.co',
      'google.co.jp', 'google.com.hk', 'google.com.tw', 'google.com.sg', 'google.co.uk',
      'android.com', 'chromium.org', 'chrome.com', 'firebaseio.com', 'firebaseapp.com',
      'recaptcha.net', 'withgoogle.com', '1e100.net', 'blogger.com', 'blogspot.com', 'googleblog.com',
      'googledrive.com', 'googlesource.com', 'googletagmanager.com', 'google-analytics.com',
    ],
    ip_cidr: [],
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'GitHub 仓库、Raw 文件、Release 下载、Pages 与容器镜像',
    domain_suffix: [
      'github.com', 'githubusercontent.com', 'githubassets.com', 'github.io', 'github.dev',
      'github.blog', 'githubstatus.com', 'githubapp.com', 'ghcr.io', 'git.io',
    ],
    ip_cidr: [],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    description: 'Telegram 客户端、网页版、链接域名与核心 IP 段',
    domain_suffix: [
      't.me', 'telegram.org', 'telegram.me', 'tdesktop.com', 'telegra.ph', 'telesco.pe', 'tg.dev', 'tx.me',
    ],
    ip_cidr: [
      '91.108.4.0/22', '91.108.8.0/21', '91.108.12.0/22', '91.108.16.0/22', '91.108.56.0/22',
      '149.154.160.0/20', '2001:67c:4e8::/48', '2001:b28:f23d::/48', '2001:b28:f23f::/48',
    ],
  },
  {
    id: 'youtube',
    name: 'YouTube',
    description: 'YouTube 视频播放、缩略图与短链接',
    domain_suffix: [
      'youtube.com', 'youtu.be', 'ytimg.com', 'googlevideo.com', 'yt.be', 'youtube-nocookie.com', 'youtubei.googleapis.com',
    ],
    ip_cidr: [],
  },
  {
    id: 'twitter',
    name: 'X / Twitter',
    description: 'X / Twitter 主站、图片 CDN 与短链',
    domain_suffix: [
      'x.com', 'twitter.com', 'twimg.com', 't.co', 'tweetdeck.com', 'twitpic.com',
    ],
    ip_cidr: [],
  },
  {
    id: 'dev',
    name: '海外开发与社区',
    description: 'Docker、StackOverflow、Reddit、Discord、Wikipedia、Medium、Vercel、Notion 等',
    domain_suffix: [
      'stackoverflow.com', 'stackexchange.com', 'sstatic.net', 'docker.io', 'docker.com',
      'medium.com', 'reddit.com', 'redd.it', 'redditstatic.com', 'redditmedia.com',
      'discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net',
      'wikipedia.org', 'wikimedia.org', 'v2ex.com', 'notion.so', 'notion.site',
      'vercel.com', 'vercel.app', 'netlify.com', 'archive.org', 'imgur.com',
      'bbc.com', 'bbc.co.uk', 'nytimes.com', 'nyt.com', 'twitch.tv', 'pixiv.net',
    ],
    ip_cidr: [],
  },
];

export const PRESET_BY_ID = new Map(PRESET_CATALOG.map(item => [item.id, item]));
