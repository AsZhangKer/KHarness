// 调试功能改为「连点版本号五次」临时开启：只在当前服务进程内存里记，重启后自动恢复隐藏。
let unlocked = false;

module.exports = {
  unlock() { unlocked = true; return true; },
  isUnlocked() { return unlocked; },
  lock() { unlocked = false; },
};
