// SQLite rows can contain integer flags even when the model declares a boolean.
export function sessionUser(user: {
  id: string;
  email: string;
  displayName?: string | null;
  emailVerified: boolean | number;
}) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    emailVerified: user.emailVerified === true || user.emailVerified === 1,
  };
}
