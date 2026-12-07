import 'server-only';
import { headers } from 'next/headers';
import { getAuth } from './auth';

/** The signed-in user for this request, or null. */
export async function getSession() {
  return getAuth().api.getSession({ headers: await headers() });
}
