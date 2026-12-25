#version 300 es
precision mediump float;
in highp vec2 v_uv;
out vec4 fragColor;
uniform sampler2D u_tex0;
uniform highp vec2 u_pt0;
uniform sampler2D u_tex1;
uniform highp vec2 u_pt1;
uniform highp vec2 u_size1;

vec4 hook() {
    vec2 f0 = fract(v_uv * u_size1);
    ivec2 i0 = ivec2(f0 * vec2(2.0));
    vec4 d2s = texture(u_tex1, (vec2(0.5) - f0) * u_pt1 + v_uv);
    int idx = i0.y * 2 + i0.x;
    float c0 = (idx == 0) ? d2s.x : (idx == 1) ? d2s.y : (idx == 2) ? d2s.z : d2s.w;
    vec3 outRgb = clamp(vec3(c0) + texture(u_tex0, v_uv).rgb, 0.0, 1.0);
    return vec4(outRgb, 1.0);
}
void main() {
    fragColor = hook();
}
