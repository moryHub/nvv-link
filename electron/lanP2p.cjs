const dgram = require('dgram')
const http = require('http')
const os = require('os')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { sanitizeFilename, resolveSafeChildPath, isDangerousFileExtension } = require('./pathSecurity.cjs')

const DISCOVERY_PORT = 41234
const MAX_EVENT_BODY_BYTES = 32 * 1024 * 1024

function ensureUniqueFilePath(targetPath) {
  if (!fs.existsSync(targetPath)) return targetPath
  const dir = path.dirname(targetPath)
  const ext = path.extname(targetPath)
  const stem = path.basename(targetPath, ext)
  let idx = 1
  while (idx < 1000) {
    const candidate = path.join(dir, `${stem} (${idx})${ext}`)
    if (!fs.existsSync(candidate)) return candidate
    idx += 1
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`)
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.heic', '.avif'])
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv', '.flv', '.m4v'])

function getFileSaveBucket(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase()
  if (IMAGE_EXTS.has(ext)) return 'Images'
  if (VIDEO_EXTS.has(ext)) return 'Videos'
  return 'Files'
}

function resolvePeerSaveTarget(baseSaveDir, _senderName, _remoteIp, fileName, relativePath = '', now = new Date()) {
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date()
  const monthFolder = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  const safeName = sanitizeFilename(fileName, `file-${Date.now()}.bin`)
  const relSegments = String(relativePath || '')
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..')
  const bucket = relSegments.length > 0 ? 'Files' : getFileSaveBucket(safeName)
  const rawTarget =
    relSegments.length > 0
      ? resolveSafeChildPath(baseSaveDir, bucket, monthFolder, ...relSegments)
      : resolveSafeChildPath(baseSaveDir, bucket, monthFolder, safeName)
  return ensureUniqueFilePath(rawTarget)
}

function ipToInt(ip) {
  const parts = String(ip).trim().split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
}

function normalizeSubnetCidr(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  // Handle simple prefixes like "172.16", "172.16.", "172.16.*", "192.168.1", "10"
  if (!s.includes('/')) {
    s = s.replace(/\.\*+$/, '').replace(/\.+$/, '')
    const segs = s.split('.').filter((p) => p.length > 0)
    if (segs.length === 0 || segs.length > 4) return ''
    if (segs.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return ''
    if (segs.length === 1) return `${segs[0]}.0.0.0/8`
    if (segs.length === 2) return `${segs[0]}.${segs[1]}.0.0/16`
    if (segs.length === 3) return `${segs[0]}.${segs[1]}.${segs[2]}.0/24`
    const last = Number(segs[3])
    return last === 0 ? `${segs[0]}.${segs[1]}.${segs[2]}.0/24` : `${segs.join('.')}/32`
  }
  return s
}

function isIpInCidr(ip, cidr) {
  const ipInt = ipToInt(ip)
  if (ipInt === null) return false
  const normalized = normalizeSubnetCidr(cidr)
  if (!normalized) return false
  const [netStr, prefixStr] = normalized.split('/')
  const netInt = ipToInt(netStr)
  if (netInt === null) return false
  const prefix = prefixStr !== undefined ? Number(prefixStr) : 24
  if (Number.isNaN(prefix) || prefix < 0 || prefix > 32) return false
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0
  return (ipInt & mask) === (netInt & mask)
}

function isIpInSubnets(ip, subnets = []) {
  if (!Array.isArray(subnets) || subnets.length === 0) return true
  if (ip === '127.0.0.1') return true
  return subnets.some((cidr) => isIpInCidr(ip, cidr))
}

function isVirtualInterfaceName(name = '') {
  const lower = String(name).toLowerCase()
  return /(docker|veth|virbr|vmnet|vmware|virtualbox|vbox|wsl|hyper-v|vethernet|tun|tap|br-|hamachi|zerotier|tailscale)/.test(
    lower
  )
}

function getNetworkInterfacesList() {
  const ifaces = os.networkInterfaces()
  const result = []
  for (const [name, addrs] of Object.entries(ifaces)) {
    const isVirtual = isVirtualInterfaceName(name)
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const ipInt = ipToInt(addr.address)
        const maskInt = ipToInt(addr.netmask)
        let broadcast = '255.255.255.255'
        let prefix = 24
        if (ipInt !== null && maskInt !== null) {
          const bcastInt = (ipInt | (~maskInt >>> 0)) >>> 0
          broadcast = [
            (bcastInt >>> 24) & 255,
            (bcastInt >>> 16) & 255,
            (bcastInt >>> 8) & 255,
            bcastInt & 255
          ].join('.')
          // Count leading 1 bits in netmask
          let m = maskInt >>> 0
          let bits = 0
          while (m & 0x80000000) {
            bits++
            m = (m << 1) >>> 0
          }
          if (bits > 0 && bits <= 32) prefix = bits
        }
        result.push({
          name,
          address: addr.address,
          netmask: addr.netmask,
          prefix,
          broadcast,
          isVirtual
        })
      }
    }
  }
  // Prefer physical NICs over virtual/docker/VPN adapters
  result.sort((a, b) => Number(a.isVirtual) - Number(b.isVirtual))
  return result
}

function computeBroadcastTargets(subnets, nics) {
  const targets = new Set(['255.255.255.255'])
  for (const nic of nics) {
    if (nic.broadcast) targets.add(nic.broadcast)
  }
  for (const rawCidr of subnets || []) {
    const normalized = normalizeSubnetCidr(rawCidr)
    if (!normalized) continue
    const [netStr, prefixStr] = normalized.split('/')
    const netInt = ipToInt(netStr)
    const prefix = prefixStr !== undefined ? Number(prefixStr) : 24
    if (netInt !== null && !Number.isNaN(prefix) && prefix >= 16 && prefix <= 32) {
      const mask = (~0 << (32 - prefix)) >>> 0
      const bcastInt = (netInt | (~mask >>> 0)) >>> 0
      targets.add(
        [
          (bcastInt >>> 24) & 255,
          (bcastInt >>> 16) & 255,
          (bcastInt >>> 8) & 255,
          bcastInt & 255
        ].join('.')
      )
    }
  }
  return Array.from(targets)
}

class LanP2pEngine {
  constructor() {
    this.httpServer = null
    this.udpSocket = null
    this.broadcastTimer = null
    this.pruneTimer = null
    this.peers = new Map() // peerId -> peerInfo
    this.sharedGroupFiles = new Map() // fileId -> { fileId, filePath, fileName, fileSize, sessionId }
    this.sharedP2pFiles = new Map() // fileId -> { fileId, filePath, fileName, fileSize, allowedIps: Set, createdAt }
    this.config = {
      bindInterface: '0.0.0.0',
      port: 3001,
      whitelistSubnets: ['192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12'],
      autoAcceptFiles: true,
      autoAcceptMaxMB: 50,
      blockDangerousAutoAccept: true,
      autoSaveDir: '',
      groupFilesIndexPath: '',
      p2pFilesIndexPath: ''
    }
    const osName = os.userInfo().username || ''
    const safeDefaultName =
      !osName || ['admin', 'administrator', 'root'].includes(osName.toLowerCase()) ? os.hostname() || '内网同事' : osName
    this.selfUser = {
      id: `u-${os.hostname()}-${crypto.randomBytes(2).toString('hex')}`,
      name: safeDefaultName,
      empId: '',
      dept: os.hostname(),
      bio: '',
      status: 'online',
      avatarColor: '#2F7CF6',
      appVersion: (() => {
        try {
          return require('../package.json').version || ''
        } catch {
          return ''
        }
      })()
    }
    this.onPeersChange = () => {}
    this.onIncomingEvent = () => {}
    this._lastHintProbeAt = new Map()
    this.unreachableHints = new Map()
    this._lastSubnetSweepAt = new Map()
    this._httpSweepGen = 0
    this._sweepTick = 0
  }

  getActiveLocalIp() {
    if (this.config.bindInterface && this.config.bindInterface !== '0.0.0.0') {
      return this.config.bindInterface
    }
    const nics = getNetworkInterfacesList()
    const physicalMatched = nics.find((n) => !n.isVirtual && isIpInSubnets(n.address, this.config.whitelistSubnets))
    const anyMatched = nics.find((n) => isIpInSubnets(n.address, this.config.whitelistSubnets))
    return physicalMatched?.address || anyMatched?.address || nics[0]?.address || '127.0.0.1'
  }

  async start({ config, selfUser, onPeersChange, onIncomingEvent }) {
    await this.stop()
    if (config) this.config = { ...this.config, ...config }
    if (selfUser) this.selfUser = { ...this.selfUser, ...selfUser }
    if (onPeersChange) this.onPeersChange = onPeersChange
    if (onIncomingEvent) this.onIncomingEvent = onIncomingEvent

    if (this.config.autoSaveDir) {
      fs.mkdirSync(this.config.autoSaveDir, { recursive: true })
    }
    this._loadGroupFilesIndex()
    this._loadP2pFilesIndex()

    await this._startHttpListener()
    await this._startUdpDiscovery()
    return this.getStatus()
  }

  updateSelfUser(user) {
    this.selfUser = { ...this.selfUser, ...user }
    this._broadcastPresence()
  }

  updateConfig(nextConfig) {
    const needRestart =
      (nextConfig.bindInterface && nextConfig.bindInterface !== this.config.bindInterface) ||
      (nextConfig.port && Number(nextConfig.port) !== Number(this.config.port))
    this.config = { ...this.config, ...nextConfig }
    if (this.config.autoSaveDir) {
      fs.mkdirSync(this.config.autoSaveDir, { recursive: true })
    }
    if (needRestart) {
      return this.start({ config: this.config, selfUser: this.selfUser })
    }
    this._prunePeers()
    this._broadcastPresence()
    this.sweepLocalSubnets({ forceHttp: true })
    return Promise.resolve(this.getStatus())
  }

  _startHttpListener() {
    const basePort = Number(this.config.port || 3001)
    const bindHost = this.config.bindInterface || '0.0.0.0'

    const tryListen = (portToTry, attemptsLeft) =>
      new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
          res.setHeader('Access-Control-Allow-Origin', '*')
          if (req.method === 'GET' && req.url === '/p2p/ping') {
            const remoteIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
            if (remoteIp && isIpInSubnets(remoteIp, this.config.whitelistSubnets)) {
              const rawCaller = req.headers['x-nvv-self']
              if (rawCaller && typeof rawCaller === 'string' && rawCaller.length < 16384) {
                try {
                  const caller = JSON.parse(Buffer.from(rawCaller, 'base64').toString('utf8'))
                  if (caller && caller.id && caller.id !== this.selfUser.id) {
                    const peer = {
                      ...caller,
                      ip: remoteIp,
                      port: Number(caller.port) || 3001,
                      online: true,
                      lastSeen: Date.now()
                    }
                    const prev = this.peers.get(peer.id)
                    this.peers.set(peer.id, peer)
                    this.unreachableHints.delete(remoteIp)
                    if (!prev || prev.name !== peer.name || prev.status !== peer.status || prev.ip !== peer.ip || prev.appVersion !== peer.appVersion || prev.bio !== peer.bio || prev.avatar !== peer.avatar) {
                      this.onPeersChange(this.getPeersList())
                    }
                    if (!prev) {
                      this.sweepSubnetForIp(remoteIp)
                    }
                  }
                } catch {
                  // ignore malformed caller header
                }
              }
            }
            const peerHints = Array.from(this.peers.values())
              .filter((p) => p.online && p.ip && p.ip !== remoteIp)
              .slice(0, 100)
              .map((p) => ({ ip: p.ip, port: p.port || 3001 }))
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(
              JSON.stringify({
                ok: true,
                user: { ...this.selfUser, ip: this.getActiveLocalIp(), port: this.config.port },
                peerHints
              })
            )
            return
          }

          if (req.method === 'POST' && req.url === '/p2p/event') {
            const chunks = []
            let receivedBytes = 0
            let aborted = false
            req.on('data', (chunk) => {
              if (aborted) return
              receivedBytes += chunk.length
              if (receivedBytes > MAX_EVENT_BODY_BYTES) {
                aborted = true
                res.writeHead(413)
                res.end(JSON.stringify({ error: 'Payload too large' }))
                req.destroy()
                return
              }
              chunks.push(chunk)
            })
            req.on('end', () => {
              if (aborted) return
              try {
                const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
                const remoteIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
                if (!isIpInSubnets(remoteIp, this.config.whitelistSubnets)) {
                  res.writeHead(403)
                  res.end(JSON.stringify({ error: 'IP not in whitelist subnets' }))
                  return
                }

                if (payload?.data && typeof payload.data === 'object') {
                  payload.data.senderIp = remoteIp
                  this._rememberIncomingPeer(payload.data, remoteIp)
                }

                // Auto-save file in per-peer IP subfolder if enabled and within security/size policy
                if (
                  payload.type === 'message:new' &&
                  payload.data?.msgType === 'file' &&
                  this.config.autoAcceptFiles &&
                  this.config.autoSaveDir &&
                  typeof payload.data.content === 'string'
                ) {
                  const match = payload.data.content.match(/^data:([^;]+);base64,(.+)$/)
                  if (match) {
                    const maxMB = Math.max(1, Math.min(2048, Number(this.config.autoAcceptMaxMB) || 50))
                    const maxAutoBytes = maxMB * 1024 * 1024
                    const buf = Buffer.from(match[2], 'base64')
                    const blockedByExt =
                      this.config.blockDangerousAutoAccept !== false &&
                      isDangerousFileExtension(payload.data.fileName)
                    if (buf.length <= maxAutoBytes && !blockedByExt) {
                      const baseSaveDir = this.config.autoSaveDir || path.join(os.tmpdir(), 'NVV-Link')
                      const targetPath = resolvePeerSaveTarget(
                        baseSaveDir,
                        payload.data.senderName,
                        remoteIp,
                        payload.data.fileName,
                        payload.data.relativePath
                      )
                      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
                      fs.writeFileSync(targetPath, buf)
                      payload.data.savedLocalPath = targetPath
                    } else {
                      payload.data.pendingDownload = true
                      payload.data.skipReason = blockedByExt ? 'dangerous_ext' : 'exceeds_max_size'
                    }
                  }
                }

                this.onIncomingEvent(payload)
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ ok: true }))
              } catch (err) {
                res.writeHead(400)
                res.end(JSON.stringify({ error: err.message }))
              }
            })
            return
          }

          if (req.method === 'POST' && req.url === '/p2p/file') {
            const remoteIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
            if (!isIpInSubnets(remoteIp, this.config.whitelistSubnets)) {
              res.writeHead(403)
              res.end(JSON.stringify({ error: 'IP not in whitelist subnets' }))
              req.destroy()
              return
            }
            let meta = {}
            try {
              const rawMeta = req.headers['x-nvv-meta'] || ''
              meta = JSON.parse(Buffer.from(String(rawMeta), 'base64').toString('utf8'))
            } catch {
              res.writeHead(400)
              res.end(JSON.stringify({ error: 'Invalid file metadata' }))
              req.destroy()
              return
            }
            const maxMB = Math.max(1, Math.min(2048, Number(this.config.autoAcceptMaxMB) || 50))
            const maxAutoBytes = maxMB * 1024 * 1024
            const expectedBytes = Math.max(
              Number(meta.fileSize) || 0,
              Number(req.headers['content-length']) || 0
            )
            const blockedByExt =
              this.config.blockDangerousAutoAccept !== false &&
              isDangerousFileExtension(meta.fileName)
            const shouldAutoAccept =
              Boolean(this.config.autoAcceptFiles && this.config.autoSaveDir) &&
              expectedBytes <= maxAutoBytes &&
              !blockedByExt

            if (!shouldAutoAccept) {
              req.pause()
              this._rememberIncomingPeer(meta, remoteIp)
              const skipReason = !this.config.autoAcceptFiles
                ? 'auto_accept_disabled'
                : blockedByExt
                  ? 'dangerous_ext'
                  : 'exceeds_max_size'
              this.onIncomingEvent({
                type: 'message:new',
                data: {
                  ...meta,
                  senderIp: remoteIp,
                  msgType: 'file',
                  content: '',
                  savedLocalPath: '',
                  pendingDownload: true,
                  skipReason,
                  p2pFileId: meta.p2pFileId || '',
                  senderPort: Number(meta.senderPort) || 3001
                }
              })
              res.writeHead(202, { 'Content-Type': 'application/json', Connection: 'close' })
              res.end(JSON.stringify({ ok: true, deferred: true, reason: skipReason }), () => {
                setTimeout(() => {
                  try {
                    req.destroy()
                  } catch {}
                }, 150)
              })
              return
            }

            const baseSaveDir = this.config.autoSaveDir || path.join(os.tmpdir(), 'NVV-Link')
            let targetPath = ''
            try {
              targetPath = resolvePeerSaveTarget(
                baseSaveDir,
                meta.senderName,
                remoteIp,
                meta.fileName,
                meta.relativePath
              )
            } catch {
              res.writeHead(400)
              res.end(JSON.stringify({ error: 'Invalid file path' }))
              req.destroy()
              return
            }
            fs.mkdirSync(path.dirname(targetPath), { recursive: true })
            const ws = fs.createWriteStream(targetPath)
            let receivedBytes = 0
            let abortedForSize = false
            req.on('data', (chunk) => {
              if (abortedForSize) return
              receivedBytes += chunk.length
              // Guard against spoofed Content-Length / meta.fileSize
              if (receivedBytes > maxAutoBytes) {
                abortedForSize = true
                req.pause()
                ws.destroy()
                try {
                  if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath)
                } catch {}
                this._rememberIncomingPeer(meta, remoteIp)
                this.onIncomingEvent({
                  type: 'message:new',
                  data: {
                    ...meta,
                    senderIp: remoteIp,
                    msgType: 'file',
                    content: '',
                    savedLocalPath: '',
                    pendingDownload: true,
                    skipReason: 'exceeds_max_size',
                    p2pFileId: meta.p2pFileId || '',
                    senderPort: Number(meta.senderPort) || 3001
                  }
                })
                if (!res.headersSent) {
                  res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' })
                  res.end(JSON.stringify({ ok: true, deferred: true, reason: 'exceeds_max_size' }), () => {
                    setTimeout(() => {
                      try {
                        req.destroy()
                      } catch {}
                    }, 150)
                  })
                } else {
                  setTimeout(() => {
                    try {
                      req.destroy()
                    } catch {}
                  }, 150)
                }
              }
            })
            req.pipe(ws)
            ws.on('finish', () => {
              if (abortedForSize) return
              this._rememberIncomingPeer(meta, remoteIp)
              this.onIncomingEvent({
                type: 'message:new',
                data: {
                  ...meta,
                  senderIp: remoteIp,
                  msgType: 'file',
                  content: '',
                  savedLocalPath: targetPath
                }
              })
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ ok: true }))
            })
            ws.on('error', (err) => {
              if (abortedForSize) return
              res.writeHead(500)
              res.end(JSON.stringify({ error: err.message }))
            })
            return
          }

          if (req.method === 'GET' && req.url.startsWith('/p2p/p2p-file')) {
            const remoteIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
            if (!isIpInSubnets(remoteIp, this.config.whitelistSubnets)) {
              res.writeHead(403)
              res.end(JSON.stringify({ error: 'IP not in whitelist subnets' }))
              return
            }
            const parsedUrl = new URL(req.url, 'http://127.0.0.1')
            const fileId = parsedUrl.searchParams.get('id') || ''
            if (!/^[a-zA-Z0-9_-]{4,128}$/.test(fileId)) {
              res.writeHead(400)
              res.end(JSON.stringify({ error: 'Invalid file id' }))
              return
            }
            const entry = this.sharedP2pFiles.get(fileId)
            if (!entry) {
              res.writeHead(404, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: 'File share expired or not found', code: 'SHARE_EXPIRED' }))
              return
            }
            if (entry.allowedIps && entry.allowedIps.size > 0 && !entry.allowedIps.has(remoteIp)) {
              res.writeHead(403, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: 'Unauthorized IP', code: 'UNAUTHORIZED' }))
              return
            }
            if (!entry.filePath || !fs.existsSync(entry.filePath)) {
              res.writeHead(410, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: 'Source file deleted or moved', code: 'SOURCE_FILE_MISSING' }))
              return
            }
            try {
              const stat = fs.statSync(entry.filePath)
              if (!stat.isFile()) {
                res.writeHead(403, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ error: 'Not a regular file', code: 'UNAUTHORIZED' }))
                return
              }
              res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': stat.size
              })
              const stream = fs.createReadStream(entry.filePath)
              stream.on('error', () => {
                try {
                  res.destroy()
                } catch {}
              })
              stream.pipe(res)
            } catch (err) {
              res.writeHead(500)
              res.end(JSON.stringify({ error: err.message }))
            }
            return
          }

          if (req.method === 'GET' && req.url.startsWith('/p2p/group-file')) {
            const remoteIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
            if (!isIpInSubnets(remoteIp, this.config.whitelistSubnets)) {
              res.writeHead(403)
              res.end(JSON.stringify({ error: 'IP not in whitelist subnets' }))
              return
            }
            const parsedUrl = new URL(req.url, 'http://127.0.0.1')
            const fileId = parsedUrl.searchParams.get('id') || ''
            if (!/^[a-zA-Z0-9_-]{4,128}$/.test(fileId)) {
              res.writeHead(400)
              res.end(JSON.stringify({ error: 'Invalid file id' }))
              return
            }
            const entry = this.sharedGroupFiles.get(fileId)
            if (!entry) {
              res.writeHead(404, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: 'Group file not found', code: 'SHARE_EXPIRED' }))
              return
            }
            if (!entry.filePath || !fs.existsSync(entry.filePath)) {
              res.writeHead(410, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: 'Source file deleted or moved', code: 'SOURCE_FILE_MISSING' }))
              return
            }
            try {
              const stat = fs.statSync(entry.filePath)
              if (!stat.isFile()) {
                res.writeHead(403, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ error: 'Not a regular file', code: 'UNAUTHORIZED' }))
                return
              }
              res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': stat.size
              })
              const stream = fs.createReadStream(entry.filePath)
              stream.on('error', () => {
                try {
                  res.destroy()
                } catch {}
              })
              stream.pipe(res)
            } catch (err) {
              res.writeHead(500)
              res.end(JSON.stringify({ error: err.message }))
            }
            return
          }

          res.writeHead(404)
          res.end()
        })

        server.once('error', (err) => {
          if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
            const nextPort = attemptsLeft === 1 ? 0 : portToTry + 1
            console.warn(`[LAN-P2P] Port ${portToTry} in use, trying ${nextPort || 'ephemeral'}...`)
            tryListen(nextPort, attemptsLeft - 1).then(resolve, reject)
          } else {
            reject(err)
          }
        })

        server.listen(portToTry, bindHost, () => {
          this.httpServer = server
          const addr = server.address()
          if (addr && typeof addr === 'object' && addr.port) {
            this.config.port = addr.port
          }
          resolve()
        })
      })

    return tryListen(basePort, 10)
  }

  _startUdpDiscovery() {
    return new Promise((resolve) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      this.udpSocket = sock

      let settled = false
      sock.once('error', (err) => {
        console.warn('[LAN-P2P] UDP discovery warning:', err.message)
        if (!settled) {
          settled = true
          resolve()
        }
      })

      sock.on('message', (msg, rinfo) => {
        try {
          const parsed = JSON.parse(msg.toString('utf8'))
          if (parsed.type === 'nvv:offline' && parsed.userId) {
            if (this.peers.delete(parsed.userId)) {
              this.onPeersChange(this.getPeersList())
            }
            return
          }
          if (parsed.type !== 'nvv:presence' || !parsed.user) return
          if (parsed.user.id === this.selfUser.id) return

          const peerIp = rinfo.address.replace(/^::ffff:/, '')
          if (!isIpInSubnets(peerIp, this.config.whitelistSubnets)) return

          const peer = {
            ...parsed.user,
            ip: peerIp,
            port: parsed.user.port || 3001,
            online: true,
            lastSeen: Date.now()
          }
          const prev = this.peers.get(peer.id)
          this.peers.set(peer.id, peer)
          this.unreachableHints.delete(peerIp)
          if (!prev || prev.name !== peer.name || prev.status !== peer.status || prev.ip !== peer.ip || prev.appVersion !== peer.appVersion || prev.bio !== peer.bio || prev.avatar !== peer.avatar) {
            this.onPeersChange(this.getPeersList())
          }
          if (!prev) {
            this.sweepSubnetForIp(peerIp)
          }
          // Unicast reply for cross-subnet discovery where broadcast cannot reach sender
          const now = Date.now()
          if (!prev || now - (prev._lastReplyAt || 0) > 4000) {
            peer._lastReplyAt = now
            this._sendPresenceToIp(peerIp)
          }
        } catch {
          // ignore malformed packet
        }
      })

      sock.bind(DISCOVERY_PORT, () => {
        if (!settled) {
          settled = true
          this.udpSocket = sock
          sock.on('error', (err) => {
            console.warn('[LAN-P2P] UDP runtime warning:', err.message)
          })
          try {
            sock.setBroadcast(true)
          } catch {
            // ignore
          }
          this._broadcastPresence()
          this.sweepLocalSubnets()
          this._lastNicSignature = getNetworkInterfacesList().map((n) => n.address).sort().join(',')
          this.broadcastTimer = setInterval(() => this._broadcastPresence(), 4000)
          this.pruneTimer = setInterval(() => this._prunePeers(), 5000)
          this.sweepTimer = setInterval(() => {
            this._sweepTick += 1
            this.sweepLocalSubnets({ udpOnly: this._sweepTick % 6 !== 0 })
          }, 30000)
          this.nicWatchTimer = setInterval(() => {
            const sig = getNetworkInterfacesList().map((n) => n.address).sort().join(',')
            if (sig && sig !== this._lastNicSignature) {
              this._lastNicSignature = sig
              this._broadcastPresence()
              this.sweepLocalSubnets()
            }
          }, 10000)
          resolve()
        }
      })
    })
  }

  _buildSafeUserSnapshot(maxAvatarLen = 12000) {
    const u = {
      ...this.selfUser,
      ip: this.getActiveLocalIp(),
      port: Number(this.config.port || 3001)
    }
    if (typeof u.avatar === 'string' && u.avatar.length > maxAvatarLen) {
      delete u.avatar
    }
    return u
  }

  _buildPresenceBuffer() {
    const now = Date.now()
    const u = this._buildSafeUserSnapshot(12000)
    const sig = `${u.id}|${u.name}|${u.status}|${u.ip}|${u.port}|${u.bio || ''}|${u.avatar || ''}`
    if (this._cachedPresenceBuf && this._cachedPresenceSig === sig && now - this._cachedPresenceAt < 10000) {
      return this._cachedPresenceBuf
    }
    this._cachedPresenceSig = sig
    this._cachedPresenceAt = now
    this._cachedPresenceBuf = Buffer.from(JSON.stringify({ type: 'nvv:presence', user: u }))
    return this._cachedPresenceBuf
  }

  _getSelfHeaderBase64() {
    const now = Date.now()
    const u = this._buildSafeUserSnapshot(4096)
    const sig = `${u.id}|${u.name}|${u.status}|${u.ip}|${u.port}|${u.bio || ''}|${u.avatar || ''}`
    if (this._cachedSelfHeader && this._cachedSelfHeaderSig === sig && now - this._cachedSelfHeaderAt < 10000) {
      return this._cachedSelfHeader
    }
    this._cachedSelfHeaderSig = sig
    this._cachedSelfHeaderAt = now
    this._cachedSelfHeader = Buffer.from(JSON.stringify(u), 'utf8').toString('base64')
    return this._cachedSelfHeader
  }

  async probePeerIp(ip, { force = false } = {}) {
    const targetPort = Number(this.config.port || 3001)
    if (!ip || ipToInt(ip) === null || ip === '127.0.0.1') {
      return { ok: false, ip, port: targetPort, reason: 'invalid-ip' }
    }
    const nics = getNetworkInterfacesList()
    if (nics.some((n) => n.address === ip)) {
      return { ok: false, ip, port: targetPort, reason: 'self-ip' }
    }
    if (!isIpInSubnets(ip, this.config.whitelistSubnets)) {
      return { ok: false, ip, port: targetPort, reason: 'not-in-whitelist' }
    }
    const now = Date.now()
    const lastAt = this._lastHintProbeAt.get(ip) || 0
    if (!force && now - lastAt < 4000) {
      return { ok: false, ip, port: targetPort, reason: 'throttled' }
    }
    this._lastHintProbeAt.set(ip, now)
    this._sendPresenceToIp(ip)
    const ok = await this._probePing(ip, targetPort, 1000)
    if (ok) {
      this.unreachableHints.delete(ip)
    } else {
      if (this.unreachableHints.size >= 20) {
        const oldestKey = this.unreachableHints.keys().next().value
        if (oldestKey) this.unreachableHints.delete(oldestKey)
      }
      this.unreachableHints.set(ip, { ip, port: targetPort, time: Date.now() })
    }
    return { ok, ip, port: targetPort }
  }

  getUnreachableHints() {
    const cutoff = Date.now() - 10 * 60 * 1000
    const list = []
    for (const [ip, item] of this.unreachableHints.entries()) {
      if (item.time < cutoff) {
        this.unreachableHints.delete(ip)
      } else {
        list.push(item)
      }
    }
    return list
  }

  sweepSubnetForIp(ip, { force = false } = {}) {
    if (!ip || ipToInt(ip) === null || ip === '127.0.0.1') return
    if (!isIpInSubnets(ip, this.config.whitelistSubnets)) return
    const parts = String(ip).split('.')
    if (parts.length !== 4) return
    const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`
    const nics = getNetworkInterfacesList()
    const localPrefixes = new Set(nics.map((n) => n.address.split('.').slice(0, 3).join('.')))
    if (localPrefixes.has(prefix)) return

    const now = Date.now()
    const lastAt = this._lastSubnetSweepAt.get(prefix) || 0
    if (!force && now - lastAt < 60000) return
    this._lastSubnetSweepAt.set(prefix, now)

    const localIps = new Set(nics.map((n) => n.address))
    const payload = this._buildPresenceBuffer()
    const targets = []
    for (let i = 1; i <= 254; i++) {
      const candidate = `${prefix}.${i}`
      if (localIps.has(candidate)) continue
      targets.push(candidate)
      if (this.udpSocket) {
        try {
          this.udpSocket.send(payload, 0, payload.length, DISCOVERY_PORT, candidate)
        } catch {
          // ignore
        }
      }
    }

    const probePort = Number(this.config.port || 3001)
    const queue = targets.slice()
    const concurrency = 24
    Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (queue.length > 0) {
          const targetIp = queue.shift()
          if (targetIp) await this._probePing(targetIp, probePort, 400)
        }
      })
    ).catch(() => {})
  }

  _ingestPeerHints(peerHints = []) {
    if (!Array.isArray(peerHints) || peerHints.length === 0) return
    const nics = getNetworkInterfacesList()
    const localIps = new Set(nics.map((n) => n.address))
    const onlineIps = new Set(Array.from(this.peers.values()).filter((p) => p.online && p.ip).map((p) => p.ip))
    const queue = []
    for (const h of peerHints) {
      const hip = typeof h === 'string' ? h : h?.ip
      if (!hip || ipToInt(hip) === null || hip === '127.0.0.1') continue
      if (localIps.has(hip) || onlineIps.has(hip)) continue
      if (!isIpInSubnets(hip, this.config.whitelistSubnets)) continue
      queue.push({ ip: hip, port: Number(h?.port) || Number(this.config.port || 3001) })
    }
    if (queue.length === 0) return
    const concurrency = 8
    Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (queue.length > 0) {
          const item = queue.shift()
          if (!item) continue
          const now = Date.now()
          const lastAt = this._lastHintProbeAt.get(item.ip) || 0
          if (now - lastAt < 15000) continue
          this._lastHintProbeAt.set(item.ip, now)
          this._sendPresenceToIp(item.ip)
          await this._probePing(item.ip, item.port, 800)
        }
      })
    ).catch(() => {})
  }

  seedKnownPeerIps(ips = []) {
    if (!Array.isArray(ips) || ips.length === 0) return
    const unique = Array.from(new Set(ips.filter((ip) => ip && ipToInt(ip) !== null && ip !== '127.0.0.1'))).slice(0, 50)
    this._ingestPeerHints(unique)
    for (const ip of unique) {
      this.sweepSubnetForIp(ip)
    }
  }

  _sendPresenceToIp(ip) {
    if (!this.udpSocket || !ip) return
    const payload = this._buildPresenceBuffer()
    try {
      this.udpSocket.send(payload, 0, payload.length, DISCOVERY_PORT, ip)
    } catch {
      // ignore
    }
  }

  _rememberIncomingPeer(data, remoteIp) {
    if (!data || !data.senderId || data.senderId === this.selfUser.id || data.senderId === 'system' || !remoteIp) {
      return
    }
    const existing = this.peers.get(data.senderId)
    const port = Number(data.senderPort) || existing?.port || 3001
    if (existing) {
      existing.ip = remoteIp
      existing.port = port
      existing.online = true
      existing.lastSeen = Date.now()
      if (data.senderName && !existing.name) existing.name = data.senderName
      return
    }
    const peer = {
      id: data.senderId,
      name: data.senderName || '内网同事',
      empId: '',
      dept: '',
      bio: '',
      status: 'online',
      avatarColor: '#2F7CF6',
      ip: remoteIp,
      port,
      online: true,
      lastSeen: Date.now()
    }
    this.peers.set(peer.id, peer)
    this.onPeersChange(this.getPeersList())
    this._probePing(remoteIp, port)
  }

  _probePing(ip, port = 3001, timeoutMs = 600) {
    return new Promise((resolve) => {
      const selfHeader = this._getSelfHeaderBase64()
      const req = http.get(
        {
          hostname: ip,
          port: Number(port) || 3001,
          path: '/p2p/ping',
          agent: false,
          headers: {
            'x-nvv-self': selfHeader
          },
          timeout: timeoutMs
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume()
            resolve(false)
            return
          }
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => {
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              const u = parsed?.user
              if (u && u.id && u.id !== this.selfUser.id && isIpInSubnets(ip, this.config.whitelistSubnets)) {
                const peer = {
                  ...u,
                  ip,
                  port: Number(u.port) || Number(port) || 3001,
                  online: true,
                  lastSeen: Date.now()
                }
                const prev = this.peers.get(peer.id)
                this.peers.set(peer.id, peer)
                this.unreachableHints.delete(ip)
                if (!prev || prev.name !== peer.name || prev.status !== peer.status || prev.ip !== peer.ip || prev.appVersion !== peer.appVersion || prev.bio !== peer.bio || prev.avatar !== peer.avatar) {
                  this.onPeersChange(this.getPeersList())
                }
                if (!prev) {
                  this.sweepSubnetForIp(ip)
                }
                if (Array.isArray(parsed?.peerHints)) {
                  this._ingestPeerHints(parsed.peerHints)
                }
                resolve(true)
                return
              }
            } catch {
              // ignore
            }
            resolve(false)
          })
        }
      )
      req.on('error', () => resolve(false))
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
    })
  }

  _broadcastPresence() {
    if (!this.udpSocket) return
    const payload = this._buildPresenceBuffer()
    const nics = getNetworkInterfacesList()
    const targets = computeBroadcastTargets(this.config.whitelistSubnets, nics)
    for (const target of targets) {
      try {
        this.udpSocket.send(payload, 0, payload.length, DISCOVERY_PORT, target)
      } catch {
        // ignore unreachable subnet
      }
    }
    // Keep cross-subnet peers alive via unicast UDP + HTTP ping fallback
    const localPrefixes = new Set(
      nics.map((n) => n.address.split('.').slice(0, 3).join('.'))
    )
    const now = Date.now()
    for (const peer of this.peers.values()) {
      if (!peer.ip) continue
      const prefix = peer.ip.split('.').slice(0, 3).join('.')
      if (!localPrefixes.has(prefix)) {
        this._sendPresenceToIp(peer.ip)
        if (now - (peer.lastSeen || 0) > 6000) {
          this._probePing(peer.ip, peer.port || 3001, 800)
        }
      }
    }
  }

  // Unicast subnet sweep + HTTP /p2p/ping fallback for corporate switches/VLANs & Windows/UOS multi-NIC cross-subnet discovery
  sweepLocalSubnets({ udpOnly = false, forceHttp = false } = {}) {
    if (!this.udpSocket) return
    const payload = this._buildPresenceBuffer()
    const nics = getNetworkInterfacesList()
    const localIps = new Set(nics.map((n) => n.address))
    const sweepIps = new Set()

    const addCidrRange = (baseIp, prefix) => {
      const netInt = ipToInt(baseIp)
      if (netInt === null || Number.isNaN(prefix)) return
      const effectivePrefix = prefix >= 21 && prefix <= 32 ? prefix : 24
      const mask = (~0 << (32 - effectivePrefix)) >>> 0
      const start = (netInt & mask) >>> 0
      const end = (netInt | (~mask >>> 0)) >>> 0
      const total = end - start + 1
      if (total <= 2048) {
        for (let cur = start; cur <= end; cur++) {
          const lastOctet = cur & 255
          if (effectivePrefix < 32 && (lastOctet === 0 || lastOctet === 255)) continue
          const ip = [(cur >>> 24) & 255, (cur >>> 16) & 255, (cur >>> 8) & 255, cur & 255].join('.')
          if (!localIps.has(ip)) sweepIps.add(ip)
        }
      }
    }

    for (const nic of nics) {
      if (nic.isVirtual || !isIpInSubnets(nic.address, this.config.whitelistSubnets)) continue
      addCidrRange(nic.address, nic.prefix || 24)
    }

    const defaultBroadCidrs = new Set(['192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12'])
    const localThirdOctets = Array.from(
      new Set(
        nics
          .filter((n) => !n.isVirtual)
          .map((n) => Number(String(n.address).split('.')[2]))
          .filter((v) => Number.isInteger(v) && v >= 0 && v <= 255)
      )
    )

    for (const rawCidr of this.config.whitelistSubnets || []) {
      const cidr = String(rawCidr).trim()
      const [netStr, prefixStr] = cidr.split('/')
      const prefix = prefixStr !== undefined ? Number(prefixStr) : 24
      if (prefix >= 21 && prefix <= 32) {
        addCidrRange(netStr, prefix)
      } else if (!defaultBroadCidrs.has(cidr) && prefix >= 16 && prefix <= 20) {
        // Custom /16~/20 whitelist subnet: sweep likely /24s (0, 1, 2, and local 3rd octets)
        const netInt = ipToInt(netStr)
        if (netInt !== null) {
          const mask = (~0 << (32 - prefix)) >>> 0
          const baseInt = (netInt & mask) >>> 0
          const endInt = (netInt | (~mask >>> 0)) >>> 0
          const candidateOctets = new Set([0, 1, 2, ...localThirdOctets])
          for (const oct of candidateOctets) {
            const subInt = ((baseInt & 0xffff0000) | ((oct & 255) << 8)) >>> 0
            if (subInt >= baseInt && subInt <= endInt) {
              const subIp = [(subInt >>> 24) & 255, (subInt >>> 16) & 255, (subInt >>> 8) & 255, 0].join('.')
              addCidrRange(subIp, 24)
            }
          }
        }
      }
    }

    const targets = Array.from(sweepIps)
    for (const ip of targets) {
      try {
        this.udpSocket.send(payload, 0, payload.length, DISCOVERY_PORT, ip)
      } catch {
        // ignore
      }
    }

    // Background HTTP /p2p/ping probe in case UDP discovery is blocked across subnets/firewalls
    const probePort = Number(this.config.port || 3001)
    if (!udpOnly && targets.length > 0 && (forceHttp || !this._isHttpSweeping)) {
      const gen = ++this._httpSweepGen
      this._isHttpSweeping = true
      const queue = targets.slice()
      const concurrency = 32
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (queue.length > 0 && this._httpSweepGen === gen) {
          const ip = queue.shift()
          if (ip) await this._probePing(ip, probePort, 450)
        }
      })
      Promise.allSettled(workers).finally(() => {
        if (this._httpSweepGen === gen) {
          this._isHttpSweeping = false
        }
      })
    }
  }

  _prunePeers() {
    const now = Date.now()
    let changed = false
    for (const [id, peer] of this.peers.entries()) {
      if (!isIpInSubnets(peer.ip, this.config.whitelistSubnets) || now - peer.lastSeen > 16000) {
        this.peers.delete(id)
        changed = true
      }
    }
    for (const [ip, ts] of this._lastHintProbeAt.entries()) {
      if (now - ts > 10 * 60 * 1000) this._lastHintProbeAt.delete(ip)
    }
    for (const [prefix, ts] of this._lastSubnetSweepAt.entries()) {
      if (now - ts > 30 * 60 * 1000) this._lastSubnetSweepAt.delete(prefix)
    }
    if (changed) {
      this.onPeersChange(this.getPeersList())
    }
  }

  getPeersList() {
    return Array.from(this.peers.values())
  }

  async sendEventToPeers(targetUserIds, eventPayload) {
    const body = JSON.stringify(eventPayload)
    const results = []
    const fallbackIp = eventPayload?.data?.sessionMeta?.peerIp || ''
    const localIps = new Set(getNetworkInterfacesList().map((n) => n.address))
    localIps.add('127.0.0.1')

    for (const uid of targetUserIds) {
      if (uid === this.selfUser.id) continue
      let peer = this.peers.get(uid)
      if (!peer && fallbackIp && !localIps.has(fallbackIp)) {
        peer = Array.from(this.peers.values()).find((p) => p.ip === fallbackIp) || {
          ip: fallbackIp,
          port: Number(eventPayload?.data?.sessionMeta?.peerPort) || 3001
        }
      }
      if (!peer || !peer.ip) continue
      results.push(this._postJson(peer.ip, peer.port || 3001, '/p2p/event', body))
    }
    if (results.length === 0) return { ok: false, deliveredCount: 0 }
    const settled = await Promise.allSettled(results)
    const deliveredCount = settled.filter((r) => r.status === 'fulfilled' && r.value === true).length
    return { ok: deliveredCount > 0, deliveredCount }
  }

  async sendFileToPeers(targetUserIds, filePath, msgMeta) {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, deliveredCount: 0, error: '源文件不存在或已被删除', code: 'SOURCE_FILE_MISSING' }
    }
    const results = []
    const fallbackIp = msgMeta?.sessionMeta?.peerIp || ''
    const localIps = new Set(getNetworkInterfacesList().map((n) => n.address))
    localIps.add('127.0.0.1')

    const p2pFileId = `p2pf-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    const allowedIps = new Set()
    const targetPeers = []

    for (const uid of targetUserIds) {
      if (uid === this.selfUser.id) continue
      let peer = this.peers.get(uid)
      if (!peer && fallbackIp && !localIps.has(fallbackIp)) {
        peer = Array.from(this.peers.values()).find((p) => p.ip === fallbackIp) || {
          ip: fallbackIp,
          port: Number(msgMeta?.sessionMeta?.peerPort) || 3001
        }
      }
      if (!peer || !peer.ip) continue
      allowedIps.add(peer.ip)
      targetPeers.push(peer)
    }
    if (targetPeers.length === 0) return { ok: false, deliveredCount: 0 }

    try {
      const stat = fs.statSync(filePath)
      this.sharedP2pFiles.set(p2pFileId, {
        fileId: p2pFileId,
        filePath,
        fileName: msgMeta?.fileName || path.basename(filePath),
        fileSize: stat.size,
        allowedIps,
        createdAt: Date.now()
      })
      this._saveP2pFilesIndex()
    } catch {
      return { ok: false, deliveredCount: 0, error: 'File stat failed' }
    }

    const enrichedMeta = {
      ...msgMeta,
      p2pFileId,
      senderPort: Number(this.config.port || 3001)
    }
    for (const peer of targetPeers) {
      results.push(this._streamFile(peer.ip, peer.port || 3001, filePath, enrichedMeta))
    }
    const settled = await Promise.allSettled(results)
    const delivered = settled
      .filter((r) => r.status === 'fulfilled' && r.value && r.value.ok)
      .map((r) => r.value)
    const deliveredCount = delivered.length
    const deferredReasons = [...new Set(delivered.filter((d) => d.deferred && d.reason).map((d) => d.reason))]
    return { ok: deliveredCount > 0, deliveredCount, deferredReasons }
  }

  _streamFile(host, port, filePath, msgMeta) {
    return new Promise((resolve, reject) => {
      let stat
      try {
        stat = fs.statSync(filePath)
      } catch (err) {
        reject(err)
        return
      }
      let settled = false
      let responseReceived = false
      let socketConnected = false
      let rs = null
      const stopStream = () => {
        try {
          if (rs) {
            rs.unpipe(req)
            rs.destroy()
          }
        } catch {}
      }
      const finish = (val) => {
        if (settled) return
        settled = true
        stopStream()
        resolve(val)
      }
      const fail = (err) => {
        if (settled || responseReceived) return
        settled = true
        stopStream()
        reject(err)
      }
      const metaCopy = { ...msgMeta, content: '', filePath: '', savedLocalPath: '' }
      const metaHeader = Buffer.from(JSON.stringify(metaCopy), 'utf8').toString('base64')
      const req = http.request(
        {
          hostname: host,
          port: Number(port),
          path: '/p2p/file',
          method: 'POST',
          agent: false,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': stat.size,
            'x-nvv-meta': metaHeader
          }
        },
        (res) => {
          const accepted = res.statusCode === 200 || res.statusCode === 202 || res.statusCode === 413
          if (accepted) responseReceived = true
          if (res.statusCode === 202 || res.statusCode === 413) {
            stopStream()
          }
          let body = ''
          res.on('data', (chunk) => {
            if (body.length < 1024) body += chunk.toString('utf8')
          })
          res.on('end', () => {
            if (!accepted) {
              finish({ ok: false, deferred: false, reason: '' })
              return
            }
            let parsed = {}
            try {
              if (body) parsed = JSON.parse(body)
            } catch {}
            const deferred = Boolean(parsed.deferred || res.statusCode === 202 || res.statusCode === 413)
            const reason = parsed.reason || (res.statusCode === 413 ? 'exceeds_max_size' : '')
            finish({ ok: true, deferred, reason })
          })
        }
      )
      req.on('socket', (sock) => {
        if (!sock.connecting) {
          socketConnected = true
        } else {
          sock.once('connect', () => {
            socketConnected = true
          })
        }
      })
      req.on('error', async (err) => {
        stopStream()
        if (settled || responseReceived) return
        // Older receivers (<=1.3.5) call req.destroy() before writing 202/413 when deferring auto-accept.
        // Confirm peer is actually online via /p2p/ping before treating ECONNRESET/EPIPE as deferred delivery.
        if (socketConnected && (err?.code === 'ECONNRESET' || err?.code === 'EPIPE' || err?.code === 'ECONNABORTED')) {
          const alive = await this._probePing(host, port, 1500).catch(() => false)
          if (alive) {
            const reason = isDangerousFileExtension(msgMeta?.fileName)
              ? 'dangerous_ext'
              : stat.size > 50 * 1024 * 1024
                ? 'exceeds_max_size'
                : 'auto_accept_disabled'
            finish({ ok: true, deferred: true, reason })
            return
          }
        }
        fail(err)
      })
      rs = fs.createReadStream(filePath)
      rs.on('error', (err) => {
        try {
          req.destroy(err)
        } catch {}
        fail(err)
      })
      rs.pipe(req)
    })
  }

  _postJson(host, port, urlPath, bodyStr) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: host,
          port: Number(port),
          path: urlPath,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(bodyStr)
          },
          timeout: 4000
        },
        (res) => {
          res.resume()
          resolve(res.statusCode === 200 || res.statusCode === 202 || res.statusCode === 413)
        }
      )
      req.on('error', reject)
      req.on('timeout', () => {
        req.destroy()
        reject(new Error('timeout'))
      })
      req.write(bodyStr)
      req.end()
    })
  }

  _loadGroupFilesIndex() {
    if (!this.config.groupFilesIndexPath) return
    try {
      if (fs.existsSync(this.config.groupFilesIndexPath)) {
        const list = JSON.parse(fs.readFileSync(this.config.groupFilesIndexPath, 'utf8'))
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item?.fileId && item?.filePath) {
              this.sharedGroupFiles.set(item.fileId, item)
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  _saveGroupFilesIndex() {
    if (!this.config.groupFilesIndexPath) return
    try {
      fs.mkdirSync(path.dirname(this.config.groupFilesIndexPath), { recursive: true })
      fs.writeFileSync(
        this.config.groupFilesIndexPath,
        JSON.stringify(Array.from(this.sharedGroupFiles.values()), null, 2),
        'utf8'
      )
    } catch {
      // ignore
    }
  }

  registerGroupFile({ fileId, filePath, fileName, fileSize, sessionId }) {
    if (!fileId || !filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: '文件不存在' }
    }
    this.sharedGroupFiles.set(fileId, {
      fileId,
      filePath,
      fileName: fileName || path.basename(filePath),
      fileSize: Number(fileSize) || 0,
      sessionId: sessionId || ''
    })
    this._saveGroupFilesIndex()
    return { ok: true, port: Number(this.config.port || 3001) }
  }

  unregisterGroupFile(fileId) {
    if (!fileId) return { ok: false }
    const deleted = this.sharedGroupFiles.delete(fileId)
    if (deleted) this._saveGroupFilesIndex()
    return { ok: deleted }
  }

  _loadP2pFilesIndex() {
    if (!this.config.p2pFilesIndexPath) return
    try {
      if (fs.existsSync(this.config.p2pFilesIndexPath)) {
        const list = JSON.parse(fs.readFileSync(this.config.p2pFilesIndexPath, 'utf8'))
        const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item?.fileId && item?.filePath && (!item.createdAt || item.createdAt >= cutoff)) {
              this.sharedP2pFiles.set(item.fileId, {
                ...item,
                allowedIps: new Set(Array.isArray(item.allowedIps) ? item.allowedIps : [])
              })
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  _saveP2pFilesIndex() {
    if (!this.config.p2pFilesIndexPath) return
    try {
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
      const entries = Array.from(this.sharedP2pFiles.values())
        .filter((item) => !item.createdAt || item.createdAt >= cutoff)
        .slice(-500)
        .map((item) => ({
          fileId: item.fileId,
          filePath: item.filePath,
          fileName: item.fileName,
          fileSize: item.fileSize,
          allowedIps: Array.from(item.allowedIps || []),
          createdAt: item.createdAt || Date.now()
        }))
      fs.mkdirSync(path.dirname(this.config.p2pFilesIndexPath), { recursive: true })
      fs.writeFileSync(this.config.p2pFilesIndexPath, JSON.stringify(entries), 'utf8')
    } catch {
      // ignore
    }
  }

  _downloadHttpFile({ host, port, reqPath, targetPath, timeoutMs = 30000 }) {
    return new Promise((resolve) => {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      let settled = false
      let ws = null
      const cleanupPartial = () => {
        try {
          if (ws) ws.destroy()
        } catch {}
        try {
          if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath)
        } catch {}
      }
      const done = (resObj) => {
        if (settled) return
        settled = true
        resolve(resObj)
      }

      const req = http.get(
        {
          hostname: host,
          port,
          path: reqPath,
          agent: false,
          timeout: timeoutMs
        },
        (res) => {
          if (res.statusCode !== 200) {
            const chunks = []
            res.on('data', (c) => {
              if (chunks.reduce((s, b) => s + b.length, 0) < 2048) chunks.push(c)
            })
            res.on('end', () => {
              let code = ''
              try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
                code = String(parsed?.code || '')
              } catch {}
              if (code === 'SOURCE_FILE_MISSING' || res.statusCode === 410) {
                done({ ok: false, code: 'SOURCE_FILE_MISSING', error: '对方已删除或移动原文件，无法下载' })
              } else if (code === 'SHARE_EXPIRED' || res.statusCode === 404) {
                done({ ok: false, code: 'SHARE_EXPIRED', error: '该文件分享已失效或原文件已被清理，请联系对方重发' })
              } else if (code === 'UNAUTHORIZED' || res.statusCode === 403) {
                done({ ok: false, code: 'UNAUTHORIZED', error: '无权下载该文件（IP 不在对方允许列表或白名单内）' })
              } else {
                done({ ok: false, error: `下载失败（HTTP ${res.statusCode}）` })
              }
            })
            return
          }

          const expectedBytes = Number(res.headers['content-length']) || 0
          let receivedBytes = 0
          let aborted = false
          ws = fs.createWriteStream(targetPath)

          res.on('data', (chunk) => {
            receivedBytes += chunk.length
          })
          res.on('aborted', () => {
            aborted = true
            cleanupPartial()
            done({ ok: false, error: '下载中断，对方可能已取消或离线，请重试' })
          })
          res.on('error', (err) => {
            aborted = true
            cleanupPartial()
            done({ ok: false, error: `下载中断：${err.message}` })
          })
          ws.on('error', (err) => {
            aborted = true
            cleanupPartial()
            done({ ok: false, error: err.message })
          })
          ws.on('finish', () => {
            if (aborted || settled) return
            if (!res.complete || (expectedBytes > 0 && receivedBytes < expectedBytes)) {
              cleanupPartial()
              done({ ok: false, error: '下载不完整，对方可能已取消或断开连接，请重试' })
              return
            }
            done({ ok: true, localPath: targetPath })
          })
          res.pipe(ws)
        }
      )
      req.on('error', (err) => {
        cleanupPartial()
        if (['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(err?.code)) {
          done({ ok: false, code: 'PEER_OFFLINE', error: '对方当前不在线或网络不可达，无法下载' })
          return
        }
        done({ ok: false, error: `无法连接对方：${err.message}` })
      })
      req.on('timeout', () => {
        req.destroy()
        cleanupPartial()
        done({ ok: false, error: '下载超时，请确认网络通畅后重试' })
      })
    })
  }

  downloadGroupFile({ host, port = 3001, fileId, fileName, sessionName = '群文件' }) {
    if (!host || !fileId) {
      return Promise.resolve({ ok: false, error: '缺少上传方地址或文件 ID' })
    }
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(String(fileId))) {
      return Promise.resolve({ ok: false, error: '非法的群文件 ID' })
    }
    if (ipToInt(host) === null || host === '127.0.0.1' || !isIpInSubnets(host, this.config.whitelistSubnets)) {
      return Promise.resolve({ ok: false, error: '上传方 IP 不在允许的内网白名单网段内' })
    }
    const numPort = Number(port) || 3001
    if (!Number.isInteger(numPort) || numPort < 1024 || numPort > 65535) {
      return Promise.resolve({ ok: false, error: '非法的服务端口' })
    }
    const baseSaveDir = this.config.autoSaveDir || path.join(os.tmpdir(), 'NVV-Link')
    const safeSession = sanitizeFilename(sessionName || '群文件', '群文件')
    const safeName = sanitizeFilename(fileName, `group-file-${Date.now()}.bin`)
    let targetPath = ''
    try {
      targetPath = resolveSafeChildPath(baseSaveDir, `群文件_${safeSession}`, safeName)
    } catch {
      return Promise.resolve({ ok: false, error: '非法的目标文件路径' })
    }
    return this._downloadHttpFile({
      host,
      port: numPort,
      reqPath: `/p2p/group-file?id=${encodeURIComponent(fileId)}`,
      targetPath,
      timeoutMs: 15000
    })
  }

  downloadDeferredFile({ senderIp, senderPort, p2pFileId, fileName, senderName, relativePath }) {
    const host = String(senderIp || '').trim()
    const numPort = Number(senderPort) || 3001
    if (!host || !p2pFileId || !/^[a-zA-Z0-9_-]{4,128}$/.test(String(p2pFileId))) {
      return Promise.resolve({ ok: false, error: '缺少文件下载参数或参数非法' })
    }
    if (!isIpInSubnets(host, this.config.whitelistSubnets)) {
      return Promise.resolve({ ok: false, error: '发送方 IP 不在白名单网段内，已拒绝下载' })
    }
    const baseSaveDir = this.config.autoSaveDir || path.join(os.tmpdir(), 'NVV-Link')
    let targetPath = ''
    try {
      targetPath = resolvePeerSaveTarget(baseSaveDir, senderName, host, fileName, relativePath)
    } catch {
      return Promise.resolve({ ok: false, error: '非法的目标文件路径' })
    }
    return this._downloadHttpFile({
      host,
      port: numPort,
      reqPath: `/p2p/p2p-file?id=${encodeURIComponent(p2pFileId)}`,
      targetPath,
      timeoutMs: 30000
    })
  }

  getStatus() {
    return {
      running: !!this.httpServer,
      localIp: this.getActiveLocalIp(),
      port: Number(this.config.port || 3001),
      discoveryPort: DISCOVERY_PORT,
      peerCount: this.peers.size,
      nics: getNetworkInterfacesList()
    }
  }

  async stop() {
    if (this.broadcastTimer) {
      clearInterval(this.broadcastTimer)
      this.broadcastTimer = null
    }
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer)
      this.pruneTimer = null
    }
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    if (this.nicWatchTimer) {
      clearInterval(this.nicWatchTimer)
      this.nicWatchTimer = null
    }
    if (this.udpSocket) {
      try {
        const offlineBuf = Buffer.from(JSON.stringify({ type: 'nvv:offline', userId: this.selfUser.id }))
        const nics = getNetworkInterfacesList()
        const targets = new Set(computeBroadcastTargets(this.config.whitelistSubnets, nics))
        for (const p of this.peers.values()) {
          if (p.ip) targets.add(p.ip)
        }
        for (const target of targets) {
          try {
            this.udpSocket.send(offlineBuf, 0, offlineBuf.length, DISCOVERY_PORT, target)
          } catch {
            // ignore
          }
        }
        await new Promise((r) => setTimeout(r, 60))
        this.udpSocket.close()
      } catch {
        // ignore
      }
      this.udpSocket = null
    }
    if (this.httpServer) {
      await new Promise((resolve) => {
        this.httpServer.close(() => resolve())
      })
      this.httpServer = null
    }
  }
}

module.exports = {
  LanP2pEngine,
  isIpInCidr,
  isIpInSubnets,
  getNetworkInterfacesList,
  resolvePeerSaveTarget
}
