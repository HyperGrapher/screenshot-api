// One implementation of the signing scheme: the Node SDK (tested against testdata/signing-vectors.json).
import { canonicalQuery, type QueryPairs, signQuery } from '@repo/sdk-node';

export const canonical = (params: QueryPairs) => canonicalQuery(params);
export const sign = (secret: string, params: QueryPairs) => signQuery(secret, params);
