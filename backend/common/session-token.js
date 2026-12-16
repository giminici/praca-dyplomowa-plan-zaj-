const sessionTokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tabIdPattern = sessionTokenPattern;
const sessionCookieName = 'planner_session';

const getHeader = (req, name) => (
  typeof req.get === 'function' ? req.get(name) : req.headers?.[name.toLowerCase()]
);

const isTabSessionRequest = (req) => getHeader(req, 'x-session-mode') === 'tab';

const getSessionCookieName = (req) => {
  if (!isTabSessionRequest(req)) return sessionCookieName;
  const tabId = getHeader(req, 'x-session-id') || '';
  return tabIdPattern.test(tabId) ? `${sessionCookieName}_${tabId}` : null;
};

const getSessionToken = (req) => {
  const cookieName = getSessionCookieName(req);
  if (!cookieName) return null;

  const cookieHeader = req.headers?.cookie || '';
  const cookie = cookieHeader.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`));
  const cookieToken = cookie?.slice(cookieName.length + 1);
  return typeof cookieToken === 'string' && sessionTokenPattern.test(cookieToken) ? cookieToken : null;
};

module.exports = { getSessionCookieName, getSessionToken, isTabSessionRequest };
