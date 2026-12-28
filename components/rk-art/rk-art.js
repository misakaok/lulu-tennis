// 球拍示意图：3D 渲染的光影图盖在按品牌 / 系列配色（utils/racket-art.js）画的平涂颜色上（utils/racket-svg.js），不画品牌标志、不用产品图，也没有照片上传。
//   用法：<rk-art class="rk-ph" brand="{{r.brand}}" model="{{r.model}}" look="{{r.look}}" />（正方形；大小、圆角、底色由页面的 class 决定）
//   look（可选）：utils/racket.js 的 lookOf 算出的手柄、竖线、横线颜色，画成本人这支拍现在的样子；不传按默认画
const A = require('../../utils/racket-art');
const S = require('../../utils/racket-svg');

Component({
  options: { virtualHost: true, styleIsolation: 'apply-shared' },
  externalClasses: ['class'],
  properties: {
    brand: { type: String, value: '' },
    model: { type: String, value: '' },
    look: { type: Object, value: null },
    upright: { type: Boolean, value: false }, // 竖放（默认斜放）
    laid: { type: Boolean, value: false }, // 平放在场地上：右下方有影子（球拍页展台）
    fine: { type: Boolean, value: false }, // 大图和淡紫底上的（配重页、球拍详情）：画出拍线细节；没写 fine、laid 的都按小图画
  },
  // 复合监听：切拍时 brand / model / look / upright 同时变只生成一次 SVG、只调一次 setData
  observers: {
    'brand, model, look, upright, laid, fine': function () { if (this._ready) this.paint(); },
  },
  data: { uri: '', shape: 'mid', light: 'mid' },
  lifetimes: {
    attached() { this._ready = true; this.paint(); },
    detached() { this._ready = false; },
  },
  methods: {
    paint() {
      const c = A.artFor(this.data.brand, this.data.model, this.data.look);
      const { laid, fine } = this.data;
      const uri = S.uriOf(laid ? Object.assign({}, c, { d: 1 }) : fine ? c : Object.assign({}, c, { t: 1 }));
      if (uri !== this.data.uri) this.setData({ uri, light: S.shapeOf(c) + (laid || fine ? '' : '-t'), shape: S.shapeOf(c) });
    },
  },
});
