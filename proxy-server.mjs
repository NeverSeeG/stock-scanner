/**
 * 本地代理服务器
 * 解决腾讯行情 API 在浏览器中的跨域问题
 * 运行: node proxy-server.mjs
 */

import http from 'http'
import https from 'https'
import { URL } from 'url'

const PORT = 3001

const server = http.createServer((req, res) => {
  // CORS 允许所有来源
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') {
    res.writeHead(200)
    res.end()
    return
  }

  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`)
  const targetUrl = parsedUrl.searchParams.get('url')

  if (!targetUrl) {
    res.writeHead(400)
    res.end(JSON.stringify({ error: 'Missing url parameter' }))
    return
  }

  console.log(`[Proxy] ${targetUrl}`)

  // 只允许代理腾讯行情相关域名
  const allowed = ['qt.gtimg.cn', 'web.ifzq.gtimg.cn', 'finance.qq.com']
  const target = new URL(targetUrl)
  if (!allowed.some(d => target.hostname.endsWith(d))) {
    res.writeHead(403)
    res.end(JSON.stringify({ error: 'Domain not allowed' }))
    return
  }

  const options = {
    hostname: target.hostname,
    path: target.pathname + target.search,
    method: 'GET',
    headers: {
      'Referer': 'https://finance.qq.com',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    },
  }

  const proxyReq = https.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode || 200, {
      'Content-Type': proxyRes.headers['content-type'] || 'text/plain',
      'Access-Control-Allow-Origin': '*',
    })
    proxyRes.pipe(res)
  })

  proxyReq.on('error', (e) => {
    console.error('[Proxy Error]', e.message)
    res.writeHead(502)
    res.end(JSON.stringify({ error: e.message }))
  })

  proxyReq.end()
})

server.listen(PORT, () => {
  console.log(`✅ 代理服务器已启动: http://localhost:${PORT}`)
  console.log(`使用方式: http://localhost:${PORT}/proxy?url=<目标URL>`)
})
