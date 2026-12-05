import { getRun, context } from '../lib/store.mjs';
import { getDiff } from '../lib/runtime.mjs';
console.log(JSON.stringify(await getDiff(context(getRun(process.argv[2])))));

