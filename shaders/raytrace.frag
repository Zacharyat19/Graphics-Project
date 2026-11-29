#version 330 core

in vec2 uv;
out vec4 frag_color;

uniform mat4 uInvViewProj;

uniform float uEta;
const int iter = 1000;
const float H = 0.001;

float f(vec3 x)
{
    return length(x) - 1.0;
}

vec3 grad(vec3 x)
{
    float dx = f(x + vec3(H, 0.0, 0.0)) - f(x - vec3(H, 0.0, 0.0));
    float dy = f(x + vec3(0.0, H, 0.0)) - f(x - vec3(0.0, H, 0.0));
    float dz = f(x + vec3(0.0, 0.0, H)) - f(x - vec3(0.0, 0.0, H));

    return vec3(dx, dy, dz) / (2.0 * H);
}

void main()
{
    vec4 near = uInvViewProj * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec4 far = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);

    vec3 origin = near.xyz / near.w;
    vec3 dir = normalize(far.xyz / far.w - origin);

    float t = 0.0;
    float prev = f(origin);
    bool hit = false;

    for(int i = 0; i < iter; ++i)
    {
        t = t + uEta;
        float cur = f(origin + t * dir);
        if(prev > 0.0 && cur <= 0.0)
        {
            hit = true;
            break;
        }

        prev = cur;
    }

    if(hit)
    {
        float t_out = t - uEta;
        float t_in = t;

        for(int i = 0; i < 8; ++i)
        {
            float mid = (t_out + t_in) * 0.5;

            if(f(origin + mid * dir) > 0.0)
            {
                t_out = mid;
            }
            else
            {
                t_in = mid;
            }
        }

        t = t_in;

        vec3 p = origin + t * dir;
        vec3 n = normalize(grad(p));
        vec3 l = normalize(vec3(1.0, 1.0, 1.0));

        float d = max(dot(n, l), 0.0);
        float brightness = 0.3 + 0.7 * d;

        frag_color = vec4(vec3(brightness), 1.0);
    }
    else
    {
        frag_color = vec4(0.0, 0.0, 0.0, 1.0);
    }
}
