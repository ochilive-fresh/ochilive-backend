// Express 4 does not forward rejected promises from async handlers, which
// leaves the request hanging forever. Wrap handlers so failures reach the
// error-handling middleware and return a real response.
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

const wrapRouter = (router) => {
  if (!router || !Array.isArray(router.stack)) return router;
  router.stack.forEach((layer) => {
    if (!layer.route || !Array.isArray(layer.route.stack)) return;
    layer.route.stack.forEach((routeLayer) => {
      const handle = routeLayer.handle;
      if (typeof handle !== 'function' || handle.length === 4 || handle.__asyncWrapped) return;
      const wrapped = asyncHandler(handle);
      wrapped.__asyncWrapped = true;
      routeLayer.handle = wrapped;
    });
  });
  return router;
};

module.exports = { asyncHandler, wrapRouter };
