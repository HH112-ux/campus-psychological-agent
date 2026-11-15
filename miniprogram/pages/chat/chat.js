// pages/chat/chat.js —— 对话页：SSE 流式 + 非流式降级 + 危机卡片
const api = require('../../utils/api')
const { openSse } = require('../../utils/sse')

const MAX_LEN = 2000
const COUNT_HINT_AT = MAX_LEN - 200 // 输入到 1800 字以上才提示，不常驻显示
const MAX_RECORD_SECONDS = 60 // 单段录音时长上限（与后端体积上限呼应）

// 只在接近上限时出现的字数提示：默认不渲染，避免每时每刻的压迫感
// 边界口径：1999「还能写 1 字」可发送；2000「已写满 2000 字」可发送；2001「超出 1 字」禁用发送
function countHint(v) {
  const len = (v || '').length
  if (len <= COUNT_HINT_AT) return { showCount: false, countText: '', over: false }
  const left = MAX_LEN - len
  return {
    showCount: true,
    countText: left < 0 ? `超出 ${-left} 字` : left === 0 ? `已写满 ${MAX_LEN} 字` : `还能写 ${left} 字`,
    over: left < 0,
  }
}

// 情绪角标展示映射（P3：对话页本轮识别）
const EMOTION_META = {
  anxious: { text: '焦虑', colorClass: 'emotion-badge--red' },
  depressed: { text: '低落', colorClass: 'emotion-badge--blue' },
  calm: { text: '平静', colorClass: 'emotion-badge--green' },
  ok: { text: '还行', colorClass: 'emotion-badge--green' },
  angry: { text: '烦躁', colorClass: 'emotion-badge--orange' },
  other: { text: '其他', colorClass: 'emotion-badge--gray' },
}

function decorateEmotion(emo) {
  if (!emo) return null
  const meta = EMOTION_META[emo.type] || { text: emo.type, colorClass: 'emotion-badge--gray' }
  return { ...emo, emotionText: meta.text, colorClass: meta.colorClass }
}

// 流式请求失败的可读提示（B-10：非 2xx / 非事件流一律走这里，不得静默丢弃回复）
function streamErrorMessage(err) {
  const status = err && (err.statusCode || err.code)
  if (status === 401) return '登录状态已过期，请退出后重新进入小程序'
  if (status === 403) return '当前账号暂时无法发送消息，请稍后再试'
  if (status === 429) return '消息发送太频繁，休息一下再试'
  if (typeof status === 'number' && status >= 500) return '服务暂时不可用，请稍后重试'
  if (err && err.code === -3) return '服务响应格式异常，请稍后重试'
  return '刚刚连接中断了，这句话没有发出去，再试一次好吗？'
}

Page({
  data: {
    sessionId: '',
    ready: false, // 会话初始化（登录+建会话/加载历史）完成前不可发送
    messages: [], // {key, role, content, degraded} 或 {key, card:'mid', resources}
    inputValue: '',
    sending: false,
    typing: false,
    highCard: null, // 高危卡片：置顶常驻
    scrollTo: '',
    seq: 0,
    chunkSupported: true,
    showCount: false,
    countText: '',
    over: false,
    canSend: false,
    recording: false, // V5：正在录音
    recordSeconds: 0, // 录音已进行秒数
    transcribing: false, // V5：正在转写
  },

  onLoad(options) {
    this._streamText = ''
    this._sseTask = null
    this._recordTimer = null
    this._initOptions = options || {}
    this._initing = false
    this._initFailed = false
    this.app = getApp()
    this._initRecorder()
    this._init()
  },

  // tab 切换只触发 onShow，不重新走 onLoad；首次初始化失败（如后端未就绪、网络抖动）
  // 后回到本页时自动重试，避免页面永久停在「对话正在准备中」
  onShow() {
    if (!this.data.ready && !this._initing && this._initFailed) this._init()
  },

  _init() {
    if (this._initing || this.data.ready) return Promise.resolve()
    this._initing = true
    const options = this._initOptions || {}

    return api
      .ensureLogin()
      .then(() => this.detectChunk())
      .then(() => {
        if (this.data.sessionId) return this.loadDetail()
        if (options.session_id) {
          this.setData({ sessionId: options.session_id })
          return this.loadDetail()
        }
        return this.createSession()
      })
      .then(() => {
        // 就绪后同步刷新发送可用态（用户可能已在输入框敲好内容）
        const v = this.data.inputValue
        this._initFailed = false
        this.setData({
          ready: true,
          canSend: v.trim().length > 0 && v.length <= MAX_LEN && !this.data.sending,
        })
      })
      .catch((err) => {
        this._initFailed = true
        // B-3：未同意隐私政策，服务端返回 2007；对话页不建会话，引导回首页同意
        if (err && err.code === 2007) {
          wx.showModal({
            title: '需要先同意隐私政策',
            content: '请先在首页阅读并同意《隐私政策》，再开始对话。',
            showCancel: false,
            confirmText: '去首页',
            success: () => wx.switchTab({ url: '/pages/index/index' }),
          })
          return
        }
        if (err && err.code === 2003) {
          wx.showModal({
            title: '会话数量已达上限',
            content: `最多保留 ${api.SESSION_CONCURRENCY_LIMIT} 个进行中的对话，请先在列表删除一个旧会话。`,
            showCancel: false,
            confirmText: '我知道了',
            success: () => wx.switchTab({ url: '/pages/index/index' }),
          })
        } else {
          wx.showToast({ title: (err && err.message) || '加载失败', icon: 'none' })
        }
      })
      .finally(() => {
        this._initing = false
      })
  },

  onUnload() {
    if (this._sseTask) {
      try {
        this._sseTask.abort()
      } catch (e) {}
    }
    this._clearRecordTimer()
    if (this._recorder && this.data.recording) {
      try {
        this._recorder.stop()
      } catch (e) {}
    }
  },

  // ---------- V5 语音输入：录音 → 转写 → 用户确认后发送 ----------
  _initRecorder() {
    this._recorder = wx.getRecorderManager()
    this._recorder.onStart(() => {
      this.setData({ recording: true, recordSeconds: 0 })
      this._recordTimer = setInterval(() => {
        const s = this.data.recordSeconds + 1
        this.setData({ recordSeconds: s })
        if (s >= MAX_RECORD_SECONDS) this.stopRecord() // 到达上限自动停止
      }, 1000)
    })
    this._recorder.onStop((res) => {
      this._clearRecordTimer()
      this.setData({ recording: false })
      if (!res || !res.tempFilePath) return
      if ((res.duration || 0) < 1000) {
        wx.showToast({ title: '说得太短啦，再说一次', icon: 'none' })
        return
      }
      this.transcribe(res.tempFilePath)
    })
    this._recorder.onError(() => {
      this._clearRecordTimer()
      this.setData({ recording: false })
      wx.showModal({
        title: '无法使用麦克风',
        content: '请在「设置」中允许使用麦克风，或直接用键盘输入。',
        showCancel: false,
        confirmText: '我知道了',
      })
    })
  },

  _clearRecordTimer() {
    if (this._recordTimer) {
      clearInterval(this._recordTimer)
      this._recordTimer = null
    }
  },

  toggleRecord() {
    if (this.data.sending || this.data.transcribing) return
    if (this.data.recording) {
      this.stopRecord()
      return
    }
    this._recorder.start({
      format: 'mp3',
      duration: MAX_RECORD_SECONDS * 1000,
      sampleRate: 16000,
      encodeBitRate: 48000,
      numberOfChannels: 1,
    })
  },

  stopRecord() {
    try {
      this._recorder.stop()
    } catch (e) {}
  },

  // 上传录音转写；结果填入输入框，由用户确认（可编辑）后再发送，避免误转写
  transcribe(filePath) {
    this.setData({ transcribing: true })
    api
      .transcribeAudio(filePath)
      .then((d) => {
        this.setData({ transcribing: false })
        const text = ((d && d.text) || '').trim()
        if (!text) {
          wx.showToast({ title: '没听清，请再说一次', icon: 'none' })
          return
        }
        const merged = (this.data.inputValue || '').trim() + text
        this.setData({
          inputValue: merged,
          canSend: merged.length <= MAX_LEN && !this.data.sending && this.data.ready,
          ...countHint(merged),
        })
        wx.showToast({ title: '已转写，确认后点发送', icon: 'none' })
      })
      .catch((err) => {
        this.setData({ transcribing: false })
        wx.showToast({
          title: (err && err.message) || '语音转写失败，请用键盘输入',
          icon: 'none',
        })
      })
  },

  // 探测基础库是否支持分块接收（用幂等的 /health，不污染对话）
  detectChunk() {
    return new Promise((resolve) => {
      try {
        const task = wx.request({
          url: api.base() + '/health',
          method: 'GET',
          enableChunked: true,
          complete: () => {},
        })
        const ok = task && typeof task.onChunkReceived === 'function'
        this.setData({ chunkSupported: ok })
      } catch (e) {
        this.setData({ chunkSupported: false })
      }
      resolve()
    })
  },

  createSession() {
    return api.post('/api/v1/sessions', {}).then((d) => {
      this.setData({ sessionId: d.session_id })
      wx.setNavigationBarTitle({ title: d.title })
    }).catch((err) => {
      // 已达会话上限（2003）：不卡死页面，自动回退到最近一个会话继续使用
      if (err && err.code === 2003) {
        return api.get('/api/v1/sessions?page=1&page_size=5').then((list) => {
          const items = (list && list.items) || []
          if (!items.length) throw err
          const latest = items[0]
          this.setData({ sessionId: latest.session_id })
          wx.setNavigationBarTitle({ title: latest.title || '和小屿聊聊' })
          wx.showToast({ title: '已达会话上限，已回到最近对话', icon: 'none' })
          return this.loadDetail()
        })
      }
      throw err
    })
  },

  loadDetail() {
    return api.get(`/api/v1/sessions/${this.data.sessionId}`).then((d) => {
      const msgs = []
      let seq = 0
      d.messages.forEach((m) => {
        msgs.push({
          key: `m${seq++}`,
          role: m.role,
          content: m.content,
          degraded: m.degraded || false,
          emotion: decorateEmotion(m.emotion),
        })
      })
      const patch = { messages: msgs, seq }
      if (d.crisis_high_shown) {
        patch.highCard = { level: 'high', resources: (this.app.globalData.crisisResources || []) }
      }
      this.setData(patch)
      this.scrollToBottom()
    })
  },

  onInput(e) {
    const v = e.detail.value
    this.setData({
      inputValue: v,
      canSend: v.trim().length > 0 && v.length <= MAX_LEN && !this.data.sending && this.data.ready,
      ...countHint(v),
    })
  },

  // ---------- 发送 ----------
  send() {
    const content = (this.data.inputValue || '').trim()
    if (!content || this.data.sending) return
    if (content.length > MAX_LEN) {
      wx.showToast({ title: `单次最多 ${MAX_LEN} 字`, icon: 'none' })
      return
    }
    if (!this.data.ready) {
      // 初始化失败过就先重试一次，别让用户只看到一句没有下文的提示
      if (this._initFailed && !this._initing) this._init()
      wx.showToast({ title: '正在重新连接，请稍候', icon: 'none' })
      return
    }
    if (!this.data.sessionId) {
      wx.showToast({ title: '会话还没准备好，请稍候再试', icon: 'none' })
      return
    }

    // 本地立即展示用户气泡
    const userKey = `m${this.data.seq++}`
    const aiKey = `m${this.data.seq++}`
    this.setData({
      inputValue: '',
      canSend: false,
      sending: true,
      typing: true,
      ...countHint(''),
      messages: [
        ...this.data.messages,
        { key: userKey, role: 'user', content },
        { key: aiKey, role: 'assistant', content: '' },
      ],
    })
    this._aiKey = aiKey
    this._streamText = ''
    this.scrollToBottom()

    if (this.data.chunkSupported) {
      this.sendStream(content)
    } else {
      this.sendNonStream(content)
    }
  },

  _aiIndex() {
    return this.data.messages.findIndex((m) => m.key === this._aiKey)
  },

  _patchAi(patch) {
    const idx = this._aiIndex()
    if (idx < 0) return
    const data = {}
    Object.keys(patch).forEach((k) => {
      data[`messages[${idx}].${k}`] = patch[k]
    })
    this.setData(data)
  },

  // 流式
  sendStream(content) {
    const idx = this._aiIndex()
    this._sseTask = openSse({
      url: `${api.base()}/api/v1/sessions/${this.data.sessionId}/messages`,
      token: api.getAccessToken(),
      data: { content, stream: true },
      onEvent: (event, payload) => {
        if (event === 'meta') {
          this._patchAi({ userMessageId: payload.user_message_id })
        } else if (event === 'delta') {
          if (this.data.typing) this.setData({ typing: false })
          this._streamText += payload.content || ''
          this._patchAi({ content: this._streamText })
          this.scrollToBottom()
        } else if (event === 'crisis') {
          this.applyCrisis(payload)
        } else if (event === 'emotion') {
          // P3：本轮情绪识别角标（type / intensity / evidence）
          this._patchAi({ emotion: decorateEmotion(payload) })
        } else if (event === 'done') {
          this.finishTurn(payload.degraded, payload.truncated)
        } else if (event === 'error') {
          this.handleStreamBreak((payload && payload.message) || '')
        }
      },
      onError: (err) => {
        if (err && err.code === -2) {
          // 不支持分块：该请求未走对话，直接非流式
          this.sendNonStream(content)
          return
        }
        // 200 + application/json：服务端关了流式（stream_enabled=false），按普通响应渲染
        if (err && err.code === -3 && this._applyJsonReply(err.body)) return
        this.handleStreamBreak(streamErrorMessage(err))
      },
      onComplete: () => {
        // done 事件已收尾；兜底：无任何增量时必须报错，不得伪造回复
        if (!this.data.sending) return
        if (this._streamText) this.finishTurn(false)
        else this.handleStreamBreak('这条回复没有成功生成，请再试一次。')
      },
    })
  },

  // 非流式（弱网/旧基础库降级）
  sendNonStream(content) {
    api
      .post(`/api/v1/sessions/${this.data.sessionId}/messages`, { content, stream: false })
      .then((d) => {
        if (d.crisis) this.applyCrisis(d.crisis)
        this._streamText = d.assistant_reply || ''
        this._patchAi({
          content: d.assistant_reply || '',
          degraded: !!d.degraded,
          emotion: decorateEmotion(d.emotion),
        })
        this.finishTurn(!!d.degraded)
      })
      .catch((err) => {
        this._patchAi({ content: '刚刚网络开了个小差，等一下再发给我好吗？', degraded: true })
        this.setData({ sending: false, typing: false })
        wx.showToast({ title: (err && err.message) || '发送失败', icon: 'none' })
      })
  },

  // 流式中断：已收到内容则保留；无内容则给出可读错误（不自动重发，避免重复落库）
  handleStreamBreak(message) {
    const hasText = !!this._streamText
    if (!hasText) {
      this._patchAi({
        content: message || '刚刚连接中断了，这句话没有发出去，再试一次好吗？',
        degraded: true,
      })
    }
    this.setData({ sending: false, typing: false })
    wx.showToast({
      title: hasText
        ? '连接中断，已保留已回复内容'
        : (message ? '发送失败，请重试' : '连接中断，请重试'),
      icon: 'none',
    })
  },

  // 服务端关闭流式时返回普通 JSON（{code:0,data:{assistant_reply,...}}），按真实响应渲染
  _applyJsonReply(body) {
    let bodyObj = null
    try {
      bodyObj = JSON.parse(body || '')
    } catch (e) {
      return false
    }
    const d = bodyObj && bodyObj.data
    if (!d || typeof d.assistant_reply !== 'string') return false
    if (d.crisis) this.applyCrisis(d.crisis)
    this._streamText = d.assistant_reply
    this._patchAi({
      content: d.assistant_reply,
      degraded: !!d.degraded,
      emotion: decorateEmotion(d.emotion),
    })
    this.finishTurn(!!d.degraded)
    return true
  },

  applyCrisis(payload) {
    if (!payload || !payload.show_card) return
    if (payload.level === 'high') {
      this.setData({ highCard: { level: 'high', resources: payload.resources || [] } })
    } else if (payload.level === 'mid') {
      const cardKey = `m${this.data.seq++}`
      // mid 卡片插到 AI 回复之后
      const idx = this._aiIndex()
      const messages = this.data.messages.slice()
      messages.splice(idx + 1, 0, { key: cardKey, card: 'mid', resources: payload.resources || [] })
      this.setData({ messages })
      this.scrollToBottom()
    }
  },

  onDismissMid(e) {
    // 关闭对应的 mid 卡片（e.target 标记 key 由 dataset 提供）
    const key = e.currentTarget.dataset.key
    this.setData({ messages: this.data.messages.filter((m) => m.key !== key) })
  },

  finishTurn(degraded, truncated) {
    if (this._sseTask) this._sseTask = null
    const patch = { degraded: !!degraded, truncated: !!truncated }
    if (this._streamText) {
      patch.content = this._streamText
    } else {
      // 协议层 done 但无内容：给出可读失败提示，绝不用「我在听。」这类伪造文案兜底
      patch.content = '这条回复没有成功生成，请再试一次。'
      patch.degraded = true
    }
    this._patchAi(patch)
    this.setData({ sending: false, typing: false })
    this.scrollToBottom()
  },

  scrollToBottom() {
    const last = this.data.messages[this.data.messages.length - 1]
    if (last) {
      wx.nextTick(() => this.setData({ scrollTo: last.key }))
    }
  },
})
