import { createHash, generateKeyPairSync, sign } from 'node:crypto'

/** 一个能真实签名的通行密钥。`verified` 为 false 时模拟设备没有验证指纹或 PIN */
export function signingPasskey(id: string, issuer: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(jwk.x!, 'base64url'),
    Buffer.from('225820', 'hex'), Buffer.from(jwk.y!, 'base64url')])
  return {
    publicKey: cose.toString('base64url'),
    sign: (challenge: string, verified = true) => {
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: issuer }))
      const authData = Buffer.concat([createHash('sha256').update(new URL(issuer).hostname).digest(), Buffer.from(verified ? '0500000000' : '0100000000', 'hex')])
      const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), privateKey)
      return { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: {
        clientDataJSON: clientData.toString('base64url'), authenticatorData: authData.toString('base64url'), signature: signature.toString('base64url') } }
    },
  }
}
