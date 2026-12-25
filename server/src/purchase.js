// 결제 확인: 앱이 보낸 구매 증명이 애플이나 구글이 서명한 진짜인지 확인합니다.
import { X509Certificate, createVerify, createPublicKey } from "node:crypto";

const APP_ID = "kr.jjikol.app";
export const IOS_PRODUCT = "kr.jjikol.app.video";
export const ANDROID_PRODUCT = "video_upload";

// 애플 최상위 인증서(Apple Root CA - G3)의 SHA-256 지문
const APPLE_ROOT_SHA256 = "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179";
// 앱스토어 영수증용 인증서에만 들어 있는 표시(OID). DER 바이트로 적은 값입니다.
const OID_LEAF = Buffer.from("060a2a864886f7636406" + "0b01", "hex");         // 1.2.840.113635.100.6.11.1
const OID_INTERMEDIATE = Buffer.from("060a2a864886f7636406" + "0201", "hex"); // 1.2.840.113635.100.6.2.1

const b64url = (s) => Buffer.from(s, "base64url");
const hex = (buf) => Buffer.from(buf).toString("hex");
const sha256 = async (data) => hex(await crypto.subtle.digest("SHA-256", data));

function inDate(cert, at) {
  return Date.parse(cert.validFrom) <= at && at <= Date.parse(cert.validTo);
}

async function checkApple(jws, env) {
  const parts = String(jws || "").split(".");
  if (parts.length !== 3) return null;
  const header = JSON.parse(b64url(parts[0]).toString());
  if (header.alg !== "ES256" || !Array.isArray(header.x5c) || header.x5c.length !== 3) return null;
  const [leaf, mid, root] = header.x5c.map((c) => new X509Certificate(Buffer.from(c, "base64")));

  if ((await sha256(root.raw)) !== (env.APPLE_ROOT_SHA256 || APPLE_ROOT_SHA256)) return null;
  if (!mid.verify(root.publicKey) || !leaf.verify(mid.publicKey)) return null;
  if (!Buffer.from(leaf.raw).includes(OID_LEAF) || !Buffer.from(mid.raw).includes(OID_INTERMEDIATE)) return null;

  const signed = Buffer.from(parts[0] + "." + parts[1]);
  const key = await crypto.subtle.importKey("spki", leaf.publicKey.export({ format: "der", type: "spki" }), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, b64url(parts[2]), signed))) return null;

  const t = JSON.parse(b64url(parts[1]).toString());
  // 인증서는 서명한 때에 유효했으면 됩니다 (예전에 산 사람의 증명도 계속 쓸 수 있게)
  const at = Number(t.signedDate);
  if (!at || at > Date.now() + 300000 || ![leaf, mid, root].every((c) => inDate(c, at))) return null;
  if (t.bundleId !== APP_ID || t.productId !== IOS_PRODUCT || t.revocationDate) return null;
  // 심사와 TestFlight는 Sandbox 결제를 쓰므로 함께 받습니다
  if (t.environment !== "Production" && t.environment !== "Sandbox") return null;
  if (!t.originalTransactionId) return null;
  return "ios:" + t.originalTransactionId;
}

function checkGoogle(data, signature, env) {
  if (!env.GOOGLE_PLAY_PUBLIC_KEY || typeof data !== "string" || typeof signature !== "string") return null;
  const key = createPublicKey({ key: Buffer.from(env.GOOGLE_PLAY_PUBLIC_KEY, "base64"), format: "der", type: "spki" });
  const v = createVerify("RSA-SHA1"); // 구글 플레이가 정한 서명 방식
  v.update(data);
  if (!v.verify(key, signature, "base64")) return null;
  const p = JSON.parse(data);
  const ids = p.productIds || [p.productId];
  if (p.packageName !== APP_ID || !ids.includes(ANDROID_PRODUCT)) return null;
  if (Number(p.purchaseState || 0) !== 0 || !p.purchaseToken) return null; // 0 = 결제 완료
  return "android:" + p.purchaseToken;
}

// 진짜 구매면 그 구매만의 고유 번호(해시)를, 아니면 null을 돌려줍니다.
export async function checkPurchase(proof, env) {
  try {
    let id = null;
    if (proof?.platform === "ios") id = await checkApple(proof.jws, env);
    else if (proof?.platform === "android") id = checkGoogle(proof.data, proof.signature, env);
    return id ? (await sha256(Buffer.from(id))).slice(0, 40) : null;
  } catch (e) {
    return null; // 모양이 이상한 증명
  }
}
