// TKN-15 landing-islands strict 256-bit hash contract fixture
const re = /^(?:sha256|blake3|sha3-256):[0-9a-f]{64}$/;
if (!re.test('sha256:' + 'a'.repeat(64))) throw new Error('valid sha256 rejected');
if (re.test('md5:' + 'a'.repeat(32))) throw new Error('md5 accepted');
console.log(JSON.stringify({ cases: 2, passed: 2, pack: 'landing-islands' }));
