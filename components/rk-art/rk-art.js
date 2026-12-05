// 球拍示意图：按品牌 / 系列配色（utils/racket-art.js）画一支通用的球拍（SVG，utils/racket-svg.js），不画品牌标志、不用产品图，也没有照片上传。
//   用法：<rk-art class="rk-ph" brand="{{r.brand}}" model="{{r.model}}" />（大小、圆角、底色由页面的 class 决定）
const A = require('../../utils/racket-art');
const S = require('../../utils/racket-svg');

Component({
  options: { virtualHost: true, styleIsolation: 'apply-shared' },
  externalClasses: ['class'],
  properties: {
    brand: { type: String, value: '', observer: 'paint' },
    model: { type: String, value: '', observer: 'paint' },
  },
  data: { uri: S.uriOf(A.artOf('', '')) },
  lifetimes: { attached() { this.paint(); } },
  methods: {
    paint() {
      const uri = S.uriOf(A.artOf(this.data.brand, this.data.model));
      if (uri !== this.data.uri) this.setData({ uri });
    },
  },
});
