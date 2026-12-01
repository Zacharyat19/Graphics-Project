#version 330 core

// Ray tracer. Runs once per pixel:
//   1. Build a ray for this pixel from the camera.
//   2. March along the ray until f changes sign (the ray crossed the surface f = 0).
//   3. Refine the hit with bisection.
//   4. Shade the hit using the normal (gradient of f) and a fixed light.

in vec2 uv;  // 0..1 across the screen, from quad.vert
out vec4 frag_color;

uniform mat4 uInvViewProj;  // inverse of projection * view, from main.cpp

uniform float uEta;  // fixed step size, changed with Up/Down arrows
const int iter = 1000;  // max steps per ray (rays travel at most iter * uEta)
const float H = 0.001;  // small offset for finite-difference gradients

// The shape: f < 0 inside, f = 0 on the surface, f > 0 outside.
// Currently a sphere of radius 1 at the origin.
float f(vec3 x)
{
    return length(x) - 1.0;
}

// Gradient of f by central differences: how fast f changes along x, y and z.
// It points away from the surface, so normalized it is the surface normal.
vec3 grad(vec3 x)
{
    float dx = f(x + vec3(H, 0.0, 0.0)) - f(x - vec3(H, 0.0, 0.0));
    float dy = f(x + vec3(0.0, H, 0.0)) - f(x - vec3(0.0, H, 0.0));
    float dz = f(x + vec3(0.0, 0.0, H)) - f(x - vec3(0.0, 0.0, H));

    return vec3(dx, dy, dz) / (2.0 * H);
}

void main()
{
    // 1. Ray for this pixel: unproject the pixel at the near plane (z = -1)
    //    and far plane (z = 1) of NDC, then divide by w.
    vec4 near = uInvViewProj * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec4 far = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);

    vec3 origin = near.xyz / near.w;
    vec3 dir = normalize(far.xyz / far.w - origin);

    // 2. Fixed-step ray marching: step uEta at a time and stop when f goes
    //    from outside (> 0) to inside (<= 0).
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
        // 3. Bisection: the surface is between the last two steps.
        //    Halve that gap 8 times to find the hit precisely.
        float t_out = t - uEta;  // last step, outside
        float t_in = t;  // first step, inside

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

        // 4. Shading: ambient + diffuse (Lambert).
        //    Brightness depends on the angle between the normal and the light.
        vec3 p = origin + t * dir;  // hit point
        vec3 n = normalize(grad(p));  // surface normal
        vec3 l = normalize(vec3(1.0, 1.0, 1.0));  // direction toward the light (fixed in the world)

        float d = max(dot(n, l), 0.0);  // 1 facing the light, 0 side-on or facing away
        float brightness = 0.3 + 0.7 * d;  // 0.3 ambient + 0.7 diffuse

        frag_color = vec4(vec3(brightness), 1.0);
    }
    else
    {
        // Ray missed the surface: background
        frag_color = vec4(0.0, 0.0, 0.0, 1.0);
    }
}
