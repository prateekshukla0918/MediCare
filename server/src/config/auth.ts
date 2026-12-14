import 'dotenv/config';

export function readAuthConfig(env: NodeJS.ProcessEnv) {
  const jwtSecret = env.JWT_SECRET?.trim();
  if (!jwtSecret || Buffer.byteLength(jwtSecret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes. Configure a generated signing key before starting the API.');
  }

  return {
    jwtSecret,
    demoEnabled: env.NODE_ENV === 'development' && env.ENABLE_LOCAL_DEMO === 'true',
  };
}

export const authConfig = readAuthConfig(process.env);
