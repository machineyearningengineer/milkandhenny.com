import { createServer } from "node:http";

const port = Number.parseInt(process.env.TEST_S3_PORT ?? "4568", 10);
const objects = new Map();

function objectKey(requestUrl) {
  const { pathname } = new URL(requestUrl, `http://127.0.0.1:${port}`);
  const parts = pathname.split("/").filter(Boolean);
  return parts.length > 1 ? decodeURIComponent(parts.join("/")) : null;
}

const escapeXml = (text) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const unescapeXml = (text) =>
  text
    .replace(/&#(\d+);/g, (_match, code) => String.fromCharCode(Number(code)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

function sendXml(response, name, body) {
  response.writeHead(200, { "Content-Type": "application/xml" });
  response.end(
    `<?xml version="1.0" encoding="UTF-8"?><${name} xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${body}</${name}>`,
  );
}

/** ListObjectsV2 in one page: everything under `prefix`, folded into folders by `delimiter`. */
function listing(bucket, params) {
  const prefix = params.get("prefix") ?? "";
  const delimiter = params.get("delimiter") ?? "";
  const folders = new Set();
  const contents = [];
  for (const [path, object] of [...objects].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const key = path.slice(bucket.length + 1);
    if (!path.startsWith(`${bucket}/`) || !key.startsWith(prefix)) continue;
    const end = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
    if (end >= 0) folders.add(key.slice(0, end + delimiter.length));
    else {
      contents.push(
        `<Contents><Key>${escapeXml(key)}</Key><LastModified>${object.lastModified}</LastModified><Size>${object.body.byteLength}</Size></Contents>`,
      );
    }
  }
  const commonPrefixes = [...folders].map(
    (folder) => `<CommonPrefixes><Prefix>${escapeXml(folder)}</Prefix></CommonPrefixes>`,
  );
  return `<IsTruncated>false</IsTruncated>${contents.join("")}${commonPrefixes.join("")}`;
}

const server = createServer(async (request, response) => {
  const key = objectKey(request.url ?? "/");
  const { pathname, searchParams } = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const bucket = pathname.replaceAll("/", "");
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, PUT, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "*");

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === "PUT" && key) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    objects.set(key, {
      body: Buffer.concat(chunks),
      contentType: request.headers["content-type"] ?? "application/octet-stream",
      lastModified: new Date().toISOString(),
    });
    response.writeHead(200, { ETag: '"test-etag"' });
    response.end();
    return;
  }

  if (request.method === "HEAD") {
    if (!key || objects.has(key)) {
      const object = key ? objects.get(key) : undefined;
      response.writeHead(200, {
        ETag: '"test-etag"',
        ...(object
          ? {
              "Content-Length": String(object.body.byteLength),
              "Content-Type": object.contentType,
            }
          : {}),
      });
    } else response.writeHead(404);
    response.end();
    return;
  }

  if (request.method === "GET" && key && objects.has(key)) {
    const object = objects.get(key);
    response.writeHead(200, { "Content-Type": object.contentType });
    response.end(object.body);
    return;
  }

  if (request.method === "GET" && !key && searchParams.get("list-type") === "2") {
    sendXml(response, "ListBucketResult", listing(bucket, searchParams));
    return;
  }

  if (request.method === "DELETE" && key) {
    objects.delete(key);
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === "POST" && !key && searchParams.has("delete")) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    for (const [, name] of Buffer.concat(chunks)
      .toString()
      .matchAll(/<Key>([^<]*)<\/Key>/g)) {
      objects.delete(`${bucket}/${unescapeXml(name)}`);
    }
    sendXml(response, "DeleteResult", "");
    return;
  }

  response.writeHead(request.url === "/health" ? 200 : 404);
  response.end();
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`test s3 listening on ${port}\n`);
});

function close() {
  server.close(() => process.exit(0));
}

process.on("SIGINT", close);
process.on("SIGTERM", close);
