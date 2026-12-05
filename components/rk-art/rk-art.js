// 球拍示意图：按品牌 / 系列配色（utils/racket-art.js）画一支通用的球拍（SVG，utils/racket-svg.js），不画品牌标志、不用产品图，也没有照片上传。
//   用法：<rk-art class="rk-ph" brand="{{r.brand}}" model="{{r.model}}" look="{{r.look}}" />（大小、圆角、底色由页面的 class 决定）
//   look（可选）：utils/racket.js 的 lookOf 算出的手柄、竖线、横线颜色，画成本人这支拍现在的样子；不传按默认画
const A = require('../../utils/racket-art');
const S = require('../../utils/racket-svg');

Component({
  options: { virtualHost: true, styleIsolation: 'apply-shared' },
  externalClasses: ['class'],
  properties: {
    brand: { type: String, value: '', observer: 'paint' },
    model: { type: String, value: '', observer: 'paint' },
    look: { type: Object, value: null, observer: 'paint' },
  },
  data: { uri: S.uriOf(A.artOf('', '')) },
  lifetimes: { attached() { this.paint(); } },
  methods: {
    paint() {
      const uri = S.uriOf(A.artFor(this.data.brand, this.data.model, this.data.look));
      if (uri !== this.data.uri) this.setData({ uri });
    },
  },
});
