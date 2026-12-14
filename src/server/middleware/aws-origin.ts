export default defineEventHandler(event => {
  if (!useRuntimeConfig(event).passportDataBucket) return;

  // CloudFront replaces this header with the viewer host before calling the private Lambda origin.
  const host = getRequestHeader(event, 'x-passport-viewer-host');
  if (!host) return;
  event.node.req.headers.host = host;
  event.node.req.headers['x-forwarded-host'] = host;
  event.node.req.headers['x-forwarded-proto'] = 'https';
});
