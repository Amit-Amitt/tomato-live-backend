declare module 'bcrypt' {
  const bcrypt: {
    hash(password: string, rounds: number): Promise<string>;
    compare(password: string, hash: string): Promise<boolean>;
  };
  export = bcrypt;
}

declare module 'jsonwebtoken' {
  export interface JwtPayload {
    sub?: string;
    actorId?: unknown;
    role?: unknown;
    exp?: unknown;
  }
  export function sign(
    payload: object,
    secret: string,
    options: {
      algorithm: 'HS256';
      expiresIn: number;
      subject: string;
      issuer: string;
      audience: string;
    },
  ): string;
  export function verify(
    token: string,
    secret: string,
    options: { algorithms: ['HS256']; issuer: string; audience: string },
  ): string | JwtPayload;
}
