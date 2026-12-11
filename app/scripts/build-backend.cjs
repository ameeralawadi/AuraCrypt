const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const backend = path.resolve(__dirname, '../../engine');
const candidates = [process.env.CMAKE_PATH, 'cmake',
  path.join(process.env.ProgramFiles || 'C:/Program Files', 'Microsoft Visual Studio/2022/Community/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe')].filter(Boolean);
const cmake = candidates.find(file => spawnSync(file, ['--version'], { windowsHide: true, stdio: 'ignore' }).status === 0);
if (!cmake) { console.error('Install Visual Studio C++ desktop build tools with CMake, or set CMAKE_PATH.'); process.exit(1); }
const build = path.join(backend, 'build-vault');
function run(args) { const result = spawnSync(cmake, args, { stdio: 'inherit', windowsHide: true }); if(result.status !== 0) process.exit(result.status || 1); }
if (process.argv.includes('--test')) {
  const ctest = cmake === 'cmake' ? 'ctest' : path.join(path.dirname(cmake), 'ctest.exe');
  const result = spawnSync(ctest, ['--test-dir', build, '-C', 'Release', '--output-on-failure'], { stdio: 'inherit', windowsHide: true });
  process.exit(result.status || (result.error ? 1 : 0));
}
if (!fs.existsSync(path.join(backend, 'CMakeLists.txt'))) { console.error('Keep engine beside app.'); process.exit(1); }
run(['-S', backend, '-B', build, '-A', 'x64']);
run(['--build', build, '--config', 'Release']);
