export default {
  fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/api/')) {
      return env.MATCHDAY_API.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
};
