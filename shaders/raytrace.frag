#version 330 core

/*
    Ray tracer. Runs once per pixel:
    1. Build a ray for this pixel from the camera.
    2. Clip the ray to a bounding sphere (the scene only exists inside it).
    3. Trace the ray to the surface with the selected method: Harnack tracing
    (paper Algorithm 1 for f = F_STAR, Algorithm 2 for the polygons) or fixed-step
    marching (baseline).
    4. Shade the hit using the normal (gradient of f) and a fixed light.

    The scene f is chosen with the number keys: 1-3 are spherical harmonics,
    4-6 are the solid angles of nonplanar polygons.
*/
in vec2 uv;
out vec4 fragColor;

uniform mat4 uInvViewProj; // inverse of projection * view, from main.cpp
uniform float uEta;        // fixed step size, changed with Up/Down arrows
uniform int uMethod;       // 0 = Harnack tracing, 1 = original fixed-step marching (M key), 2 = wraparound-aware fixed-step marching
uniform int uScene;        // scene to render: 1-3 spherical harmonics, 4-8 polygons (number keys)
uniform vec3 uPoly[16];    // corners of the current polygon (scenes 4-8), up to 16
uniform int uPolyCount;    // how many corners of uPoly are used
uniform vec3 uBound;       // center of the bounding sphere rays are clipped to
uniform float uRadius;     // radius of the bounding sphere
uniform int uDisplayMode;  // which view to draw: one of DISPLAY_* below (N, H keys)

const int MAX_ITERS = 8192; // Harnack step cap, same as MAX_MARCH_STEPS so both methods follow the same rules
const float H = 0.001;      // small offset for finite-difference gradients

const float F_STAR = 0.0;    // target level: render the surface f = F_STAR
const float EPSILON = 0.001; // Harnack stopping tolerance (about the distance to the surface)
const float PI = 3.14159265; // for the solid angle (polygon scenes)
const float PERIOD = 4.0 * PI; // solid angle repeats every 4pi (2pi * omega, with omega = 2)
const float PHI = 2.0 * PI;    // target level: the surface is where the solid angle is 2pi (mod 4pi)

const int MAX_MARCH_STEPS = 8192; // Fixed-step cap: smallest eta (0.00125) across the widest bounding sphere (~3.2) needs ~2550

// Views selected by uDisplayMode (values must match DisplayMode in main.cpp)
const int DISPLAY_SHADED = 0;
const int DISPLAY_NORMALS = 1;
const int DISPLAY_HEATMAP = 2;
const int DISPLAY_STEP_COUNT = 3;

const float LEGEND_WIDTH = 0.03; // Heatmap legend (fraction of the screen width)

int stepCount = 0; // Iterations for this pixels ray

/*
    Signed solid angle of the polygon uPoly seen from x (paper Eq. 10).
    The polygon is split into a fan of triangles (p_i, p_i+1, z) around the
    average corner z, and the triangles' solid angles are summed. The third
    vector is called d instead of c because c() is the Harnack bound.
*/
float solidAngle(vec3 x)
{
    vec3 z = vec3(0.0); // fan center: the average corner
    for(int i = 0; i < uPolyCount; ++i)
    {
        z += uPoly[i];
    }

    z /= float(uPolyCount);

    float omega = 0.0;
    for(int i = 0; i < uPolyCount; ++i)
    {
        vec3 a = uPoly[i] - x;
        vec3 b = uPoly[(i + 1) % uPolyCount] - x; // next corner, wrapping to the first
        vec3 d = z - x;

        float la = length(a);
        float lb = length(b);
        float ld = length(d);

        // two-argument atan is atan2: it keeps the angle's quadrant
        omega += 2.0 * atan(dot(a, cross(b, d)), la * lb * ld + dot(a, b) * ld + dot(b, d) * la + dot(a, d) * lb);
    }

    return omega;
}

// Distance from x to the line segment from p to q (for R(x) on polygons)
float segmentDistance(vec3 x, vec3 p, vec3 q)
{
    vec3 e = q - p;
    float s = clamp(dot(x - p, e) / dot(e, e), 0.0, 1.0); // closest point's position along the segment, 0..1
    return length(x - (p + s * e));
}

/*
    Gradient of the solid angle (paper Eq. 11, Biot-Savart). Exact, unlike finite
    differences, which break at the 4pi jumps of the solid angle.
*/
vec3 solidAngleGrad(vec3 x)
{
    vec3 grad = vec3(0.0);
    const float minLength = 1e-7;
    for(int i = 0; i < uPolyCount; ++i)
    {
        vec3 g0 = uPoly[i] - x;                    // g_i
        vec3 g1 = uPoly[(i + 1) % uPolyCount] - x; // g_i+1, wrapping to the first corner
        float l0 = length(g0);
        float l1 = length(g1);
        if(l0 < minLength || l1 < minLength) // avoid division by zero
            continue;
        vec3 a = g0 / l0;
        vec3 b = g1 / l1;
        vec3 n = cross(a, b);
        float denom = 1.0 + dot(a, b);
        if(denom < minLength) // avoid singularities
            continue;
        grad += (1.0 / l0 + 1.0 / l1) * n / denom;
    }

    return grad;
}

/*
    The scene function. Scenes 1-3 are spherical harmonics from the paper and its
    supplement (Section 1), without their normalization constants (scaling f does
    not change where f = 0). All three are harmonic: their second derivatives sum to zero.
    1: y(x^2 - z^2) (Eq. 8). Level 0 is three planes through the origin:
       y = 0, x = z and x = -z.
    2: Y_3^0 = z(2z^2 - 3x^2 - 3y^2). Level 0 is the plane z = 0 and a cone.
    3: Y_4^0 = 35z^4 - 30z^2 r^2 + 3r^4. Level 0 is two nested cones.
    4-6: solid angle of the current polygon. The surface is its 2*PI level set.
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
    else if(uScene == 3)
    {
        float r2 = dot(x, x); // r^2 = x^2 + y^2 + z^2
        return 35.0 * x.z * x.z * x.z * x.z - 30.0 * x.z * x.z * r2 + 3.0 * r2 * r2;
    }
    else
    {
        return solidAngle(x);
    }
}

/*
    Gradient of f: how fast f changes along x, y and z. Used for the Harnack
    stopping test and the shading normal. Polygons use the exact Biot-Savart
    gradient; the spherical harmonics use central differences.
*/
vec3 gradF(vec3 x)
{
    if(uScene >= 4)
    {
        return solidAngleGrad(x); // polygons: finite differences fail at the 4pi jumps
    }

    float dx = f(x + vec3(H, 0.0, 0.0)) - f(x - vec3(H, 0.0, 0.0));
    float dy = f(x + vec3(0.0, H, 0.0)) - f(x - vec3(0.0, H, 0.0));
    float dz = f(x + vec3(0.0, 0.0, H)) - f(x - vec3(0.0, 0.0, H));

    return vec3(dx, dy, dz) / (2.0 * H);
}

/*
    Harnack bound radius: how far from x the function is guaranteed harmonic with
    lower bound c(). Polygons: the distance to the loop (the solid angle is harmonic
    everywhere except on the loop). Spherical harmonics: c() is valid inside the
    ball of radius 1.25, so a ball of radius R(x) around x stays inside it.
*/
float R(vec3 x)
{
    if(uScene >= 4)
    {
        float dist = segmentDistance(x, uPoly[0], uPoly[1]);
        for(int i = 1; i < uPolyCount; ++i)
        {
            dist = min(dist, segmentDistance(x, uPoly[i], uPoly[(i + 1) % uPolyCount]));
        }

        return dist;
    }

    return 1.25 - length(x);
}

/*
    Harnack lower bound on f. Spherical harmonics: the minimum of f over the ball
    of radius 1.25. Each f is homogeneous, so this is its minimum over the unit
    ball (from the paper's supplement) times 1.25^degree. Polygons: -4pi.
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
    else if(uScene == 3)
    {
        return -8.3705; // -(24 / 7) * 1.25^4
    }
    else
    {
        return -4.0 * PI; // polygons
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
        stepCount++;
        if(t > tMax)
        {
            break; // left the bounding sphere without hitting the surface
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
    Harnack tracing for angle-valued functions (paper Algorithm 2). The surface
    is every level PHI + k * PERIOD, so each step stays safe from both the nearest
    level below f and the nearest level above it.
    Returns the hit distance t, or -1.0 if the ray misses.
*/
float harnackTraceAngle(vec3 origin, vec3 dir, float tMin, float tMax)
{
    float t = tMin;

    for(int i = 0; i < MAX_ITERS; ++i)
    {
        stepCount++;
        if(t > tMax)
        {
            break; // left the sphere without hitting the surface
        }

        vec3 x = origin + t * dir;
        float fx = f(x);

        // The nearest target levels below and above f
        float k = (fx - PHI) / PERIOD;
        float fMinus = PERIOD * floor(k) + PHI;
        float fPlus = PERIOD * ceil(k) + PHI;

        // Hit: close enough to either level
        if(min(fx - fMinus, fPlus - fx) <= EPSILON * length(gradF(x)))
        {
            return t;
        }

        // Safe step toward each level, and take the smaller
        float aMinus = (fx - c()) / (fMinus - c());
        float aPlus = (fx - c()) / (fPlus - c());
        float rhoMinus = 0.5 * R(x) * abs(aMinus + 2.0 - sqrt(aMinus * aMinus + 8.0 * aMinus));
        float rhoPlus = 0.5 * R(x) * abs(aPlus + 2.0 - sqrt(aPlus * aPlus + 8.0 * aPlus));

        t = t + min(rhoMinus, rhoPlus);
    }

    return -1.0;
}

/*
    Which side of the target level(s) the value fx is on, for fixed-step marching.
    The ray has crossed the surface when this changes between two samples.
    Spherical harmonics: 1 at or above F_STAR, 0 below.
    Polygons: the number of the band between two neighboring levels PHI + k * PERIOD.
    The solid angle's 4pi jumps (across the fan of triangles in solidAngle) also
    change the band, so fixed-step marching finds false surfaces along them. This is
    a known weakness of naive marching on angle-valued functions, which Algorithm 2 avoids.
*/
float band(float fx)
{
    if(uScene >= 4)
    {
        return floor((fx - PHI) / PERIOD);
    }

    if(fx >= F_STAR)
    {
        return 1.0;
    }
    else
    {
        return 0.0;
    }
}

/*
    Calculate the signed angular difference between current solid angle and the target
    level PHI. Wrap the difference into the range [-2*pi, 2*pi] to handle angular discontinuties.
*/
float wrappedResidual(float fx)
{
    return mod(fx - PHI + 0.5 * PERIOD, PERIOD) - 0.5 * PERIOD;
}

/*
    Verify candidate intersection is close to the target solid angle level set.
*/
bool isValidPolygonHit(vec3 p)
{
    float residual = abs(wrappedResidual(f(p)));
    float gradientLength = length(gradF(p));
    if(isnan(gradientLength) || isinf(gradientLength) || gradientLength < 1e-6) // reject invalid/nearly zero gradients
        return false;
    float estimatedDistance = residual / gradientLength;
    return residual < 0.05 && estimatedDistance < EPSILON;
}

/*
    Fixed-step ray marching (baseline). Steps uEta at a time until the ray crosses
    a target level (band() changes), then refines the hit with bisection. Can skip
    thin features when uEta is large. Returns the hit distance t, or -1.0 if the ray misses.
*/
float marchFixed(vec3 origin, vec3 dir, float tMin, float tMax)
{
    float t = tMin;
    float prev = band(f(origin + t * dir));

    for(int i = 0; i < MAX_MARCH_STEPS; ++i)
    {
        stepCount++;
        t = t + uEta;
        if(t > tMax)
        {
            return -1.0; // left the bounding sphere without crossing the surface
        }

        float cur = band(f(origin + t * dir));
        // crossed a target level between the last two samples
        if(cur != prev)
        {
            // Bisection: halve the gap 8 times, keeping the half where the band changes
            float tBefore = t - uEta; // last step before the crossing
            float tAfter = t;         // first step after the crossing

            for(int j = 0; j < 8; ++j)
            {
                float mid = (tBefore + tAfter) * 0.5;

                // same band as before: the crossing is after mid
                if(band(f(origin + mid * dir)) == prev)
                {
                    tBefore = mid;
                }
                // band changed: the crossing is before mid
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

/*
    Fixed step ray marching with angular wraparound handling. This reduces false intersections
    caused by the 4*pi discontinuty of solid angle functions.
*/
float marchFixedWrapped(vec3 origin, vec3 dir, float tMin, float tMax)
{
    if(tMax <= tMin)
        return -1.0;
    float t = tMin;
    float prev = wrappedResidual(f(origin + t * dir));
    for(int i = 0; i < MAX_MARCH_STEPS; ++i) // advance along the ray using fixed step size
    {
        stepCount++;
        float tBefore = t;
        t = min(t + uEta, tMax);
        if(t <= tBefore)
            break;
        vec3 p = origin + t * dir;
        float cur = wrappedResidual(f(p));
        if(abs(cur) < 1e-6 && isValidPolygonHit(p))
            return t;
        bool signChanged = (prev < 0.0 && cur > 0.0) || (prev > 0.0 && cur < 0.0);
        bool continuousCrossing = abs(cur - prev) < 0.5 * PERIOD;
        if(signChanged && continuousCrossing)
        {
            float lo = tBefore;
            float hi = t;
            float left = prev;
            for(int j = 0; j < 16; ++j) // refine the intersection
            {
                float mid = 0.5 * (lo + hi);
                float value = wrappedResidual(f(origin + mid * dir));
                if((value < 0.0) == (left < 0.0))
                {
                    lo = mid;
                    left = value;
                }
                else
                    hi = mid;
            }
            float hit = 0.5 * (lo + hi);
            vec3 hitPoint = origin + hit * dir;
            if(isValidPolygonHit(hitPoint)) // return hit only it passes validation
                return hit;
        }
        prev = cur;
    }
    return -1.0;
}

// Viridis colors (#440154, #3b528b, #21918c, #5ec962, #fde725)
vec3 heatmapColor(float x)
{
    const vec3 color0 = vec3(0.267, 0.004, 0.329);
    const vec3 color1 = vec3(0.231, 0.322, 0.545);
    const vec3 color2 = vec3(0.129, 0.569, 0.549);
    const vec3 color3 = vec3(0.369, 0.788, 0.384);
    const vec3 color4 = vec3(0.992, 0.906, 0.145);

    x = clamp(x, 0.0, 1.0) * 4.0;

    if (x < 1.0) { return mix(color0, color1, x); }
    if (x < 2.0) { return mix(color1, color2, x - 1.0); }
    if (x < 3.0) { return mix(color2, color3, x - 2.0); }

    return mix(color3, color4, x - 3.0);
}

// Map steps to heatmap value (log scale, 0 = no steps, 1 = MAX_MARCH_STEPS)
float heatmapValue(float steps)
{
    return log(1.0 + steps) / log(1.0 + float(MAX_MARCH_STEPS));
}

// Legend strip (ticks at 1, 10, 100 and 1000 steps)
vec3 heatmapLegend(float y, float pixelHeight)
{
    for (int k = 0; k < 4; k++)
    {
        if (abs(y - heatmapValue(pow(10.0, float(k)))) < pixelHeight) { return vec3(1.0); }
    }

    return heatmapColor(y);
}

void main()
{
    // Heatmap legend (drawn on right screen edge)
    float pixelHeight = fwidth(uv.y);

    if (uDisplayMode == DISPLAY_HEATMAP && uv.x > 1.0 - LEGEND_WIDTH)
    {
        fragColor = vec4(heatmapLegend(uv.y, pixelHeight), 1.0);
        return;
    }

    /*
        Ray for this pixel: unproject the pixel at the near plane (z = -1)
        and far plane (z = 1) of NDC, then divide by w.
    */
    vec4 near = uInvViewProj * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec4 far = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);

    vec3 origin = near.xyz / near.w;
    vec3 dir = normalize(far.xyz / far.w - origin);

    /*
        Clip the ray to the bounding sphere (center uBound, radius uRadius): the
        unit ball for the spherical harmonics, or a sphere around the polygon's corners.
        A point origin + t * dir is on the sphere when its distance from uBound is uRadius:
        t^2 + 2 * b * t + cc = 0, with oc = origin - uBound, b = dot(oc, dir) and
        cc = dot(oc, oc) - uRadius^2 (named cc because c() is the Harnack bound).
    */
    vec3 oc = origin - uBound; // ray origin relative to the sphere's center
    float b = dot(oc, dir);
    float cc = dot(oc, oc) - uRadius * uRadius;
    float disc = b * b - cc; // negative: no real roots

    // ray misses the sphere entirely: background
    if(disc < 0.0)
    {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    float tMin = -b - sqrt(disc); // where the ray enters the sphere
    float tMax = -b + sqrt(disc); // where the ray leaves the sphere

    // camera is inside the sphere: start at the camera
    if(tMin < 0.0)
    {
        tMin = 0.0;
    }

    // Trace the ray with the selected method
    float t;
    if(uMethod == 0)
    {
        if(uScene >= 4)
            t = harnackTraceAngle(origin, dir, tMin, tMax); // polygons: Algorithm 2
        else
            t = harnackTrace(origin, dir, tMin, tMax); // spherical harmonics: Algorithm 1
    }
    else if(uMethod == 1)
    {
        t = marchFixed(origin, dir, tMin, tMax); // original fixed-step ray marching
    }
    else
    {
        if(uScene >= 4)
            t = marchFixedWrapped(origin, dir, tMin, tMax); // polygon solid angle: angular wraparound intersection
        else
            t = marchFixed(origin, dir, tMin, tMax); // original fixed-step for scenes 1-3
    }

    // Benchmark readback (steps, hit, traced)
    if (uDisplayMode == DISPLAY_STEP_COUNT)
    {
        fragColor = vec4(float(stepCount), t >= 0.0 ? 1.0 : 0.0, 1.0, 1.0);
        return;
    }

    // stepCount heatmap
    if (uDisplayMode == DISPLAY_HEATMAP)
    {
        fragColor = vec4(heatmapColor(heatmapValue(float(stepCount))), 1.0);
        return;
    }

    // ray crossed the bounding sphere without hitting the surface: background
    if(t < 0.0)
    {
        fragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }

    // ambient + diffuse
    vec3 p = origin + t * dir;    // hit point
    vec3 n = normalize(gradF(p)); // surface normal

    // visualize original surface normal in RGB
    if(uDisplayMode == DISPLAY_NORMALS)
    {
        vec3 normalColor = n * 0.5 + 0.5;
        fragColor = vec4(normalColor, 1.0);
        return;
    }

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