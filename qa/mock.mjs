// Isolated UI test process. Never send requests to real channels.
globalThis.fetch = async (url) => {
  if (url.includes("telegram.org"))
    return Response.json({ result: { message_id: 123 } });
  if (url.includes("max.ru"))
    return Response.json({ message: { body: { mid: "mid.1" } } });
  if (url.includes("vk.com"))
    return Response.json({ response: { post_id: 123 } });
  throw Error("Unexpected request");
};
