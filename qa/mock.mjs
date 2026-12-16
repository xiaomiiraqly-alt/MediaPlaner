// Isolated UI test process. Never send requests to real channels.
globalThis.fetch = async (url, options) => {
  process.send?.({
    delivery: new URL(url).pathname.split("/").at(-1),
    at: Date.now(),
  });
  if (url.includes("telegram.org"))
    return Response.json({ result: { message_id: 123 } });
  if (url.includes("max.ru"))
    return Response.json({ message: { body: { mid: "mid.1" } } });
  if (
    url.endsWith("/wall.post") &&
    options.body.get("owner_id") === "-12345" &&
    options.body.get("access_token") !== "dummy_test_token_123"
  )
    throw Error("Incorrect channel credentials");
  if (url.includes("vk.com"))
    return Response.json({ response: { post_id: 123 } });
  throw Error("Unexpected request");
};
