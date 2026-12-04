#version 330 core

/*
    Ray tracer. Runs once per pixel:
    1. Build a ray for this pixel from the camera.
    2. Clip the ray to the unit ball (the scene only exists inside it).
    3. Trace the ray to the surface f = F_STAR with the selected method:
    Harnack tracing (paper Algorithm 1) or fixed-step marching (baseline).
    4. Shade the hit using the normal (gradient of f) and a fixed light.

    The scene f is one of three spherical harmonics, chosen with the 1, 2, 3 keys.
*/
in vec2 uv;
out vec4 fragColor;

uniform mat4 uInvViewProj; // inverse of projection * view, from main.cpp
uniform float uEta;        // fixed step size, changed with Up/Down arrows
uniform int uMethod;       // 0 = Harnack tracing, 1 = fixed-step marching (M key)
uniform int uScene;        // spherical harmonic to render: 1, 2 or 3 (number keys)

const int MAX_ITERS = 1000; // max steps per ray
const float H = 0.001;      // small offset for finite-difference gradients

const float F_STAR = 0.0;    // target level: render the surface f = F_STAR
const float EPSILON = 0.001; // Harnack stopping tolerance (about the distance to the surface)

/*
    Spherical harmonics from the paper and its supplement (Section 1), without
    their normalization constants (scaling f does not change where f = 0).
    All three are harmonic: their second derivatives sum to zero.
    1: y(x^2 - z^2) (Eq. 8). Level 0 is three planes through the origin:
       y = 0, x = z and x = -z.
    2: Y_3^0 = z(2z^2 - 3x^2 - 3y^2). Level 0 is the plane z = 0 and a cone.
    3: Y_4^0 = 35z^4 - 30z^2 r^2 + 3r^4. Level 0 is two nested cones.
*/
float f(vec3 x)
{
    if(uScene == 1)
    {
        return x.x * x.x * x.y - x.y * x.z * x.z;
    }
    else if(uScene == 2)
    {
        return x.z * (2.0 * x.z * x.z - 3.0 * x.x * x.x - 3.0 * x.y * x.y);
    }
    else
    {
        float r2 = dot(x, x); // r^2 = x^2 + y^2 + z^2
        return 35.0 * x.z * x.z * x.z * x.z - 30.0 * x.z * x.z * r2 + 3.0 * r2 * r2;
    }
}

// Gradient of f by central differences: how fast f changes along x, y and z.
vec3 gradF(vec3 x)
{
    float dx = f(x + vec3(H, 0.0, 0.0)) - f(x - vec3(H, 0.0, 0.0));
    float dy = f(x + vec3(0.0, H, 0.0)) - f(x - vec3(0.0, H, 0.0));
    float dz = f(x + vec3(0.0, 0.0, H)) - f(x - vec3(0.0, 0.0, H));

    return vec3(dx, dy, dz) / (2.0 * H);
}

/*
    Harnack bound radius: c() is valid inside the ball of radius 1.25, so a ball
    of radius R(x) around x stays inside it.
*/
float R(vec3 x)
{
    return 1.25 - length(x);
}

/*
    Harnack lower bound: the minimum of f over the ball of radius 1.25.
    Each f is homogeneous, so this is its minimum over the unit ball (from the
    paper's supplement) times 1.25^degree.
*/
float c()
{
    if(uScene == 1)
    {
        return -0.7518; // -(2 / (3 * sqrt(3))) * 1.25^3
    }
    else if(uScene == 2)
    {
        return -3.9063; // -2 * 1.25^3
    }
    else
    {
        return -8.3705; // -(24 / 7) * 1.25^4
    }
}

/*
    Harnack tracing (paper Algorithm 1). Steps by the largest distance that is
    guaranteed not to cross the level set f = F_STAR, so it never skips the surface.
    Returns the hit distance t, or -1.0 if the ray misses.
*/
float harnackTrace(vec3 origin, vec3 dir, float tMin, float tMax)
{
    float t = tMin;

    for(int i = 0; i < MAX_ITERS; ++i)
    {
        if(t > tMax)
        {
            break; // left the ball without hitting the surface
        }

        vec3 x = origin + t * dir;
        float fx = f(x);

        // Hit: |f - F_STAR| / |gradF| estimates the distance to the surface
        if(abs(fx - F_STAR) <= EPSILON * length(gradF(x)))
        {
            return t;
        }

        // Safe step size from Harnack's inequality
        float a = (fx - c()) / (F_STAR - c());
        float rho = 0.5 * R(x) * abs(a + 2.0 - sqrt(a * a + 8.0 * a));

        t = t + rho;
    }

    return -1.0;
}

/*
    Fixed-step ray marching (baseline). Steps uEta at a time until f - F_STAR
    changes sign, then refines the hit with bisection. Can skip thin features
    when uEta is large. Returns the hit distance t, or -1.0 if the ray misses.
*/
float marchFixed(vec3 origin, vec3 dir, float tMin, float tMax)
{
    float t = tMin;
    float prev = f(origin + t * dir) - F_STAR;

    for(int i = 0; i < MAX_ITERS; ++i)
    {
        t = t + uEta;
        if(t > tMax)
        {
            return -1.0; // left the ball without crossing the surface
        }

        float cur = f(origin + t * dir) - F_STAR;
        // different signs multiply to a negative
        if(prev * cur <= 0.0)
        {
            // Bisection: halve the gap 8 times, keeping the half where the sign changes
            float tBefore = t - uEta; // last step before the crossing
            float tAfter = t;         // first step after the crossing
            float fBefore = prev;     // f - F_STAR at tBefore

            for(int j = 0; j < 8; ++j)
            {
                float mid = (tBefore + tAfter) * 0.5;
                float fMid = f(origin + mid * dir) - F_STAR;

                // same sign: the crossing is after mid
                if(fMid * fBefore > 0.0)
                {
                    tBefore = mid;
                    fBefore = fMid;
                }
                // sign changed: the crossing is before mid
                else
                {
                    tAfter = mid;
                }
            }

            return tAfter;
        }

        prev = cur;
    }

    return -1.0;
}

void main()
{
    /*
        Ray for this pixel: unproject the pixel at the near plane (z = -1)
        and far plane (z = 1) of NDC, then divide by w.
    */
    vec4 near = uInvViewProj * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec4 far = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);

    vec3 origin = near.xyz / near.w;
    vec3 dir = normalize(far.xyz / far.w - origin);

    /*
        Clip the ray to the unit ball.
        A point origin + t * dir is on the unit sphere when its length is 1:
        t^2 + 2 * b * t + cc = 0, with b = dot(origin, dir) and
        cc = dot(origin, origin) - 1 (named cc because c() is the Harnack bound).
    */
    float b = dot(origin, dir);
    float cc = dot(origin, origin) - 1.0;
    float disc = b * b - cc; // negative: no real roots

    // ray misses the ball entirely: background
    if(disc < 0.0)
    {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    float tMin = -b - sqrt(disc); // where the ray enters the ball
    float tMax = -b + sqrt(disc); // where the ray leaves the ball

    // camera is inside the ball: start at the camera
    if(tMin < 0.0)
    {
        tMin = 0.0;
    }

    // Trace the ray with the selected method
    float t;
    if(uMethod == 0)
    {
        t = harnackTrace(origin, dir, tMin, tMax);
    }
    else
    {
        t = marchFixed(origin, dir, tMin, tMax);
    }

    // ray crossed the ball without hitting the surface: background
    if(t < 0.0)
    {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    // ambient + diffuse
    vec3 p = origin + t * dir;    // hit point
    vec3 n = normalize(gradF(p)); // surface normal

    // two-sided lighting: flip the normal to face the camera
    if(dot(n, dir) > 0.0)
    {
        n = -n;
    }

    vec3 l = normalize(vec3(1.0, 1.0, 1.0));

    float d = max(dot(n, l), 0.0);
    float brightness = 0.3 + 0.7 * d;

    fragColor = vec4(vec3(brightness), 1.0);
}
