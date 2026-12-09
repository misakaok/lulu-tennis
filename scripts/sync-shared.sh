#!/bin/sh
# 把云函数也要用的纯逻辑文件复制进 cloudfunctions/tennis/shared/（云函数上传时只包含自己的目录）
# 改了下面任何一个文件后都要运行一次，再重新部署云函数 tennis
cd "$(dirname "$0")/.." || exit 1
for f in rules draw event official racket cup; do
  cp "utils/$f.js" "cloudfunctions/tennis/shared/$f.js"
done
# 成长档案只有 pkg-manage 分包用，放在分包里；它引用的主包共享文件在 shared/ 里是同一目录：
#   require('../../utils/rules') → require('./rules')（tests/run.js 按同样规则比对）
sed "s#require('\.\./\.\./utils/\([a-z-]*\)')#require('./\1')#g" pkg-manage/utils/growth.js > cloudfunctions/tennis/shared/growth.js
echo "已同步：utils/{rules,draw,event,official,racket,cup}.js、pkg-manage/utils/growth.js → cloudfunctions/tennis/shared/"
