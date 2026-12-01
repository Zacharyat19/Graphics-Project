#version 330 core

// Ray tracer. Runs once per pixel:
//   1. Build a ray for this pixel from the camera.
//   2. Clip the ray to the unit ball (the scene only exists inside it).
//   3. March along the ray until f changes sign (the ray crossed the surface f = 0).
//   4. Refine the hit with bisection.
//   5. Shade the hit using the normal (gradient of f) and a fixed light.
//
// Naming: camelCase for variables and functions, a "u" prefix for uniforms,
// UPPER_CASE for constants.

in vec2 uv;  // 0..1 across the screen, from quad.vert
out vec4 fragColor;

uniform mat4 uInvViewProj;  // inverse of projection * view, from main.cpp

uniform float uEta;  // fixed step size, changed with Up/Down arrows
const int MAX_ITERS = 1000;  // max steps per ray
const float H = 0.001;  // small offset for finite-difference gradients

// Spherical harmonic from the paper (Eq. 8). The surface is f = 0.
// f = y * (x - z) * (x + z), so the surface is three planes through the
// origin: y = 0, x = z and x = -z. f changes sign across each plane.
float f(vec3 x)
{
    return x.x * x.x * x.y - x.y * x.z * x.z;
}

// Gradient of f by central differences: how fast f changes along x, y and z.
// It is perpendicular to the surface, so normalized it is the surface normal.
vec3 gradF(vec3 x)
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

    // 2. Clip the ray to the unit ball.
    //    A point origin + t * dir is on the unit sphere when its length is 1:
    //    t^2 + 2 * b * t + cc = 0, with b = dot(origin, dir) and
    //    cc = dot(origin, origin) - 1 (named cc because c is used by Harnack tracing).
    float b = dot(origin, dir);
    float cc = dot(origin, origin) - 1.0;
    float disc = b * b - cc;  // negative: no real roots

    if(disc < 0.0)
    {
        // Ray misses the ball entirely: background
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    float tMin = -b - sqrt(disc);  // where the ray enters the ball
    float tMax = -b + sqrt(disc);  // where the ray leaves the ball

    if(tMin < 0.0)
    {
        tMin = 0.0;  // camera is inside the ball: start at the camera
    }

    // 3. Fixed-step ray marching: step uEta at a time from tMin to tMax and
    //    stop when f changes sign (in either direction) between two steps.
    float t = tMin;
    float prev = f(origin + t * dir);
    bool hit = false;

    for(int i = 0; i < MAX_ITERS; ++i)
    {
        t = t + uEta;
        if(t > tMax)
        {
            break;  // left the ball without crossing the surface
        }

        float cur = f(origin + t * dir);
        if(prev * cur <= 0.0)  // different signs multiply to a negative
        {
            hit = true;
            break;
        }

        prev = cur;
    }

    if(hit)
    {
        // 4. Bisection: the surface is between the last two steps.
        //    Halve that gap 8 times, each time keeping the half where f
        //    still changes sign.
        float tBefore = t - uEta;  // last step before the crossing
        float tAfter = t;  // first step after the crossing
        float fBefore = prev;  // f at tBefore

        for(int i = 0; i < 8; ++i)
        {
            float mid = (tBefore + tAfter) * 0.5;
            float fMid = f(origin + mid * dir);

            if(fMid * fBefore > 0.0)
            {
                // Same sign as before: the crossing is after mid
                tBefore = mid;
                fBefore = fMid;
            }
            else
            {
                // Sign changed: the crossing is before mid
                tAfter = mid;
            }
        }

        t = tAfter;

        // 5. Shading: ambient + diffuse (Lambert).
        //    Brightness depends on the angle between the normal and the light.
        vec3 p = origin + t * dir;  // hit point
        vec3 n = normalize(gradF(p));  // surface normal

        // Two-sided lighting: the planes can be seen from either side, so
        // flip the normal when it points away from the camera.
        if(dot(n, dir) > 0.0)
        {
            n = -n;
        }

        vec3 l = normalize(vec3(1.0, 1.0, 1.0));  // direction toward the light (fixed in the world)

        float d = max(dot(n, l), 0.0);  // 1 facing the light, 0 side-on or facing away
        float brightness = 0.3 + 0.7 * d;  // 0.3 ambient + 0.7 diffuse

        fragColor = vec4(vec3(brightness), 1.0);
    }
    else
    {
        // Ray crossed the ball without hitting the surface: background
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    }
}
