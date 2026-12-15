window.__ModuleLoader__.load({
  id: 'dsh-whale-ears',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useRef, useEffect, useCallback } = React

    const SAMPLE_RATE = 16000
    const SPEECH_RMS = 0.012
    const SILENCE_MS = 850
    const MIN_SPEECH_MS = 350
    const MAX_SEGMENT_MS = 15000

    // 把 16k 单声道 Float32 样本编码成 Host 认的 PCM16 WAV。
    function encodeWave(samples) {
      const bytes = new Uint8Array(44 + samples.length * 2)
      const view = new DataView(bytes.buffer)
      const text = (at, value) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
      text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
      view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, SAMPLE_RATE * 2, true)
      view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data')
      view.setUint32(40, samples.length * 2, true)
      for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(1, samples[i]))
        view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      }
      return bytes
    }

    function toBase64(bytes) {
      let text = ''
      for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
      return btoa(text)
    }

    function concat(chunks, length) {
      const out = new Float32Array(length)
      let at = 0
      for (const chunk of chunks) { out.set(chunk, at); at += chunk.length }
      return out
    }

    // 识别结果原样送进会话，不在客户端做名字纠正。

    return {
      inject: ['slots', 'remote'],
      apply(ctx) {
        // remote.speech / remote.session 必须显式注入，否则读取时会报
        // cannot get property "remote.speech" without inject
        ctx.inject(['remote.speech', 'remote.session'], (scope) => {
        function EarsButton(props) {
          const sessionId = props && (props.sessionId || (props.session && props.session.id) || undefined)
          const [mode, setMode] = useState('off')
          const [level, setLevel] = useState(0)
          const [note, setNote] = useState('')
          const live = useRef({ active: false, starting: false, epoch: 0, controller: null, stream: null, audio: null, analyser: null, source: null, processor: null, capturing: false, startedAt: 0, lastVoice: 0, chunks: [], total: 0, busy: false, cooldownUntil: 0, running: false, poller: 0, sessionId: undefined })
          live.current.sessionId = sessionId

          const release = useCallback(async () => {
            const s = live.current
            s.epoch = (s.epoch || 0) + 1
            s.active = false
            s.capturing = false
            s.starting = false
            s.running = false
            s.busy = false
            s.chunks = []
            s.total = 0
            if (s.controller) { try { s.controller.abort() } catch { /* noop */ } s.controller = null }
            if (s.poller) { clearInterval(s.poller); s.poller = 0 }
            try { s.processor && s.processor.disconnect() } catch { /* noop */ }
            try { s.source && s.source.disconnect() } catch { /* noop */ }
            try { s.stream && s.stream.getTracks().forEach((track) => track.stop()) } catch { /* noop */ }
            s.processor = null; s.source = null; s.analyser = null; s.stream = null
            const audio = s.audio
            s.audio = null
            if (audio && audio.state !== 'closed') { try { await audio.close() } catch { /* noop */ } }
          }, [])

          const deliver = useCallback(async (samples) => {
            const s = live.current
            if (s.busy) return
            s.busy = true
            const controller = new AbortController()
            s.controller = controller
            try {
              const wav = encodeWave(samples)
              const result = await scope.remote.speech.transcribe({ audioBase64: toBase64(wav), language: 'zh' }, controller.signal)
              if (!result || result.ok === false) throw result && result.error ? result.error : new Error('transcribe failed')
              const raw = String((result.value && result.value.text) || '').trim()
              if (raw === '') return
              // 识别期间用户可能已关掉潮声（或切走会话），关掉就不再投递。
              if (!live.current.active) return
              const sid = live.current.sessionId || sessionId
              // 〔语音〕是这个插件送进会话的标记，用来分清「说的」和「打的」。
              const text = '〔语音〕' + raw
              setNote(raw)
              if (!sid) { setNote(text + '（没拿到会话 id，没送出去）'); return }
              const sent = await scope.remote.session.prompt({
                requestId: (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()),
                sessionId: sid, mode: 'queue', content: [{ type: 'text', text }],
              })
              if (sent && sent.ok === false) throw sent.error || new Error('prompt failed')
            } catch (error) {
              if (live.current.active) setNote('出错：' + (error && error.message ? error.message : String(error)))
            } finally {
              if (s.controller === controller) s.controller = null
              s.busy = false
              s.cooldownUntil = Date.now() + 400
            }
          }, [sessionId])

          const finish = useCallback(async () => {
            const s = live.current
            if (!s.capturing) return
            const duration = Date.now() - s.startedAt
            s.capturing = false
            const samples = concat(s.chunks, s.total)
            s.chunks = []
            s.total = 0
            if (duration < MIN_SPEECH_MS) return
            setMode('thinking')
            await deliver(samples)
            setMode(live.current.active ? 'listening' : 'off')
          }, [deliver])

          const begin = useCallback(async () => {
            const s = live.current
            if (s.active || s.starting) return
            if (!navigator.mediaDevices) { setNote('这个浏览器不给麦克风'); return }
            const epoch = (s.epoch = (s.epoch || 0) + 1)
            s.starting = true
            let stream = null
            const stopStream = (st) => { try { st && st.getTracks && st.getTracks().forEach((t) => t.stop()) } catch { /* noop */ } }
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }, video: false,
              })
              // 等授权期间用户关了潮声/切走页面：release 已递增 epoch，拿到流也要立刻关掉。
              if (s.epoch !== epoch) { stopStream(stream); return }
              s.stream = stream
              const audio = new AudioContext({ sampleRate: SAMPLE_RATE })
              const source = audio.createMediaStreamSource(stream)
              const analyser = audio.createAnalyser()
              analyser.fftSize = 1024
              const processor = audio.createScriptProcessor(2048, 1, 1)
              const buffer = new Float32Array(analyser.fftSize)
              processor.onaudioprocess = (event) => {
                if (!live.current.active) return
                // 转写进行中时暂停收音，避免这段语音被 finish 收走却在 deliver 入口被直接丢掉。
                if (live.current.busy) {
                  if (s.capturing) { s.capturing = false; s.chunks = []; s.total = 0 }
                  setLevel(0)
                  return
                }
                // 回声保险：会话正在输出（running）时，潮声让开，整段丢掉。
                if (live.current.running) {
                  if (s.capturing) { s.capturing = false; s.chunks = []; s.total = 0 }
                  setLevel(0)
                  return
                }
                const input = event.inputBuffer.getChannelData(0)
                analyser.getFloatTimeDomainData(buffer)
                let sum = 0
                for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i]
                const rms = Math.sqrt(sum / buffer.length)
                const now = Date.now()
                if (rms > SPEECH_RMS && now > live.current.cooldownUntil) {
                  if (!s.capturing) { s.capturing = true; s.startedAt = now; s.chunks = []; s.total = 0 }
                  s.lastVoice = now
                  s.chunks.push(new Float32Array(input))
                  s.total += input.length
                  setLevel(Math.min(1, rms * 8))
                } else if (s.capturing) {
                  s.chunks.push(new Float32Array(input))
                  s.total += input.length
                  const quiet = now - s.lastVoice
                  if (quiet > SILENCE_MS || now - s.startedAt > MAX_SEGMENT_MS) void finish()
                } else {
                  setLevel(Math.min(1, rms * 8))
                }
              }
              source.connect(analyser)
              source.connect(processor)
              processor.connect(audio.destination)
              s.audio = audio; s.source = source; s.analyser = analyser; s.processor = processor
              s.active = true
              s.running = false
              s.cooldownUntil = 0
              // 每秒问一次会话忙不忙：会话输出时停收，说完再放 2.5 秒余量。
              // 每次轮询读 live.current.sessionId，切换会话后不会再用旧 id。
              s.poller = setInterval(() => {
                const now = live.current
                const sid = now.sessionId
                if (!now.active || !sid) return
                scope.remote.session.state({ sessionId: sid }).then((result) => {
                  if (!now.active || now.sessionId !== sid) return
                  const running = !!(result && result.ok && result.value && result.value.running)
                  if (running === now.running) return
                  now.running = running
                  if (!running) now.cooldownUntil = Date.now() + 2500
                  setNote(running ? '会话在输出，潮声让开' : '')
                }).catch(() => undefined)
              }, 1200)
              setMode('listening')
              setNote('')
            } catch (error) {
              stopStream(stream)
              if (s.epoch === epoch) {
                setNote('麦克风打不开：' + (error && error.message ? error.message : String(error)))
                await release()
                setMode('off')
              }
            } finally {
              if (s.epoch === epoch) s.starting = false
            }
          }, [finish, release])

          const toggle = useCallback(async () => {
            if (live.current.active) { await release(); setMode('off'); setLevel(0); return }
            await begin()
          }, [begin, release])

          useEffect(() => () => { void release() }, [release])

          const label = mode === 'off' ? '潮声 关' : mode === 'thinking' ? '听懂中…' : '潮声 开'
          const dotColor = mode === 'off' ? 'var(--dsw-text-tertiary, #888)' : mode === 'thinking' ? '#c9a227' : '#2f9e5f'

          return h('div', {
            style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px',
              color: 'var(--dsw-text-secondary, #666)', padding: '2px 4px', minHeight: '24px' },
          },
            h('button', {
              type: 'button', onClick: () => { void toggle() }, title: '常驻潮声：打开后，说话会被识别成文字并直接送进当前会话',
              style: { display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px',
                borderRadius: '999px', border: '1px solid var(--dsw-border, #d0d0d0)',
                background: mode === 'off' ? 'transparent' : 'rgba(47,158,95,0.12)',
                color: 'inherit', cursor: 'pointer', fontSize: '12px', lineHeight: '18px' },
            },
              h('span', { style: { width: '6px', height: '6px', borderRadius: '50%', background: dotColor } }),
              label),
            h('div', { style: { width: '44px', height: '3px', borderRadius: '2px', background: 'var(--dsw-border, #e2e2e2)', overflow: 'hidden' } },
              h('div', { style: { width: (level * 100).toFixed(0) + '%', height: '100%', background: '#2f9e5f', transition: 'width 120ms linear' } })),
            note ? h('span', { style: { maxWidth: '360px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, note) : null)
        }

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'whale-ears', order: 20,
        }, EarsButton))
        })
      },
    }
  },
})
