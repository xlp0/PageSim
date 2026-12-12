// TKN-15 studio-edge Cordis HRM zero-leak pack fixture
const disposed = [];
const register = (id) => () => disposed.push(id);
const cleanups = [register('panel-1'), register('panel-2')];
while (cleanups.length) cleanups.pop()();
if (disposed.join(',') !== 'panel-2,panel-1') throw new Error('LIFO violation');
console.log(JSON.stringify({ cases: 1, passed: 1, pack: 'studio-edge' }));
