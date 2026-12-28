'use strict'
// The standalone UI talks to the owner of the live handles. A per-session
// pipe avoids a network listener, a directory watcher and a polling worker.
const net=require('node:net')
const {randomUUID}=require('node:crypto')
const {once}=require('node:events')
const valid=value=>typeof value==='string' && /^[a-f0-9]{32}$/.test(value)
const name=id=>'\\\\.\\pipe\\codex-local-mods-'+id
const token=()=>randomUUID().replaceAll('-','')
const available=info=>valid(info?.channel) && valid(info?.key)

async function listen(toggle) {
  const control={channel:token(),key:token()}
  const clients=new Set()
  const server=net.createServer(socket=>{
    clients.add(socket)
    socket.on('error',()=>socket.destroy())
    socket.on('close',()=>clients.delete(socket))
    socket.setTimeout(3000,()=>socket.destroy())
    let buffer=''
    socket.setEncoding('utf8')
    socket.on('data',async function receive(chunk) {
      buffer+=chunk
      if (buffer.length>512) return socket.destroy()
      if (!buffer.includes('\n')) return
      socket.off('data',receive)
      socket.pause()
      let request
      try { request=JSON.parse(buffer) } catch {return socket.destroy()}
      if (request?.key!==control.key || typeof request.id!=='string' ||
          !/^[a-z0-9-]{1,128}$/i.test(request.id) || typeof request.enabled!=='boolean') return socket.destroy()
      socket.setTimeout(120000)
      try {
        await toggle(request.id,request.enabled)
        socket.end('OK\n')
      } catch (error) {
        socket.end(JSON.stringify({error:String(error.message).slice(0,200)})+'\n')
      }
    })
  })
  server.maxConnections=8
  server.listen(name(control.channel))
  await once(server,'listening')
  return {control, close() {
    for (const socket of clients) socket.destroy()
    server.close()
  }}
}
async function send(control,id,enabled) {
  if (!available(control)) throw Error('当前管理器不支持即时开关')
  const socket=net.createConnection(name(control.channel))
  const failure='无法确认本次操作，请刷新列表查看状态'
  let response=''
  try {
    socket.setTimeout(120000,()=>socket.destroy(Error(failure)))
    socket.setEncoding('utf8')
    socket.write(JSON.stringify({key:control.key,id,enabled})+'\n')
    for await (const data of socket) {
      response+=data
      if (response.length>1024) throw Error(failure)
      if (response.includes('\n')) break
    }
  } catch {throw Error(failure)}
  finally {socket.destroy()}
  if (response==='OK\n') return
  let msg
  try {msg=JSON.parse(response).error} catch {}
  throw Error(typeof msg==='string'?msg:failure)
}
module.exports={listen,send,available}
